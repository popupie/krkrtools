import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";
import { assertUniquePaths, safeRelativePath } from "../files.mjs";
import {
  XP3_MAGIC,
  MAX_INDEX_BYTES,
  MAX_FILES,
  BLOCK_BYTES,
  uint64,
  checkedRange,
  readAt,
} from "./xp3-format.mjs";

async function findArchiveOffset(handle, size) {
  const head = await readAt(handle, 0, Math.min(size, 19), size, "header");
  if (head.subarray(0, 11).equals(XP3_MAGIC)) return 0;
  if (head.toString("ascii", 0, 2) !== "MZ")
    throw new Error("Not a standard XP3 archive (bad signature).");
  // EXE-embedded XP3 archives: scan bounded chunks, including boundary overlap.
  let previous = Buffer.alloc(0);
  for (let offset = 0; offset < size; offset += BLOCK_BYTES) {
    const bytes = await readAt(
      handle,
      offset,
      Math.min(BLOCK_BYTES, size - offset),
      size,
      "EXE data",
    );
    const joined = Buffer.concat([previous, bytes]);
    let match = joined.indexOf(XP3_MAGIC);
    while (match >= 0) {
      const candidate = offset - previous.length + match;
      // The executable may also contain the signature as a string constant.
      // Require an in-bounds index pointer and recognized flag before accepting it.
      if (candidate <= size - 19) {
        const relative = (
          await readAt(handle, candidate + 11, 8, size, "embedded pointer")
        ).readBigUInt64LE();
        const index = candidate + Number(relative);
        if (
          relative >= 19n &&
          relative < BigInt(size - candidate) &&
          Number.isSafeInteger(index)
        ) {
          const flag = (
            await readAt(handle, index, 1, size, "embedded index")
          )[0];
          if (!(flag & ~0x81)) return candidate;
        }
      }
      match = joined.indexOf(XP3_MAGIC, match + 1);
    }
    previous = bytes.subarray(Math.max(0, bytes.length - 10));
  }
  throw new Error("The executable has no standard embedded XP3 archive.");
}

function* chunks(bytes, label) {
  let offset = 0;
  while (offset < bytes.length) {
    if (bytes.length - offset < 12)
      throw new Error(`Truncated XP3 ${label} chunk.`);
    const tag = bytes.toString("ascii", offset, offset + 4);
    const size = uint64(bytes, offset + 4);
    offset += 12;
    checkedRange(offset, size, bytes.length, `${tag} chunk`);
    yield { tag, body: bytes.subarray(offset, offset + size) };
    offset += size;
  }
}

function parseFile(body, archiveSize, archiveOffset) {
  const fields = new Map();
  for (const field of chunks(body, "File")) {
    if (fields.has(field.tag))
      throw new Error(`Duplicate XP3 ${field.tag} field.`);
    fields.set(field.tag, field.body);
  }
  const info = fields.get("info");
  const segm = fields.get("segm");
  const adlr = fields.get("adlr");
  if (
    !info ||
    info.length < 22 ||
    !segm ||
    segm.length % 28 ||
    !adlr ||
    adlr.length !== 4
  )
    throw new Error(
      "Unsupported or malformed XP3 File entry (info/segm/adlr required).",
    );
  const nameLength = info.readUInt16LE(20) * 2;
  let nameBytes = info.subarray(22);
  if (
    nameBytes.length === nameLength + 2 &&
    nameBytes[nameBytes.length - 2] === 0 &&
    nameBytes[nameBytes.length - 1] === 0
  ) {
    nameBytes = nameBytes.subarray(0, nameLength);
  } else if (nameBytes.length !== nameLength)
    throw new Error("Invalid XP3 filename length.");
  const decoded = new TextDecoder("utf-16le", {
    fatal: true,
    ignoreBOM: true,
  }).decode(nameBytes);
  const path = safeRelativePath(decoded);
  const flags = info.readUInt32LE(0);
  const size = uint64(info, 4);
  const storedSize = uint64(info, 12);
  const segments = [];
  let originalTotal = 0;
  let storedTotal = 0;
  for (let offset = 0; offset < segm.length; offset += 28) {
    const encoding = segm.readUInt32LE(offset);
    if (encoding !== 0 && encoding !== 1)
      throw new Error(`Unsupported XP3 segment encoding: ${encoding}`);
    const start = uint64(segm, offset + 4) + archiveOffset;
    const original = uint64(segm, offset + 12);
    const stored = uint64(segm, offset + 20);
    checkedRange(start, stored, archiveSize, "segment");
    if (encoding === 0 && stored !== original)
      throw new Error(`Invalid raw segment size: ${path}`);
    if (encoding === 1 && stored === 0)
      throw new Error(`Empty compressed segment: ${path}`);
    originalTotal += original;
    storedTotal += stored;
    if (
      !Number.isSafeInteger(originalTotal) ||
      !Number.isSafeInteger(storedTotal)
    )
      throw new Error("XP3 segment sizes overflow.");
    segments.push({
      encoding,
      offset: start,
      size: original,
      storedSize: stored,
    });
  }

  const isProtectedNotice = path.startsWith("$$$ This is a protected archive");
  const totalsMatch =
    size === originalTotal &&
    storedSize === storedTotal &&
    (size === 0 || segments.length > 0);
  if (!totalsMatch) {
    if (!isProtectedNotice)
      throw new Error(`XP3 segment totals do not match: ${path}`);
    return {
      path,
      size: originalTotal,
      storedSize: storedTotal,
      flags,
      protected: Boolean(flags & 0x80000000),
      adler32: adlr.readUInt32LE(0),
      segments,
      placeholder: true,
    };
  }
  return {
    path,
    size,
    storedSize,
    flags,
    protected: Boolean(flags & 0x80000000),
    adler32: adlr.readUInt32LE(0),
    segments,
  };
}

export async function readXp3(
  archivePath,
  { maxIndexBytes = MAX_INDEX_BYTES, maxFiles = MAX_FILES } = {},
) {
  const path = resolve(archivePath);
  const handle = await open(path, "r");
  try {
    const details = await handle.stat();
    if (!details.isFile()) throw new Error(`Not a regular file: ${path}`);
    const archiveOffset = await findArchiveOffset(handle, details.size);
    let next =
      uint64(
        await readAt(
          handle,
          archiveOffset + 11,
          8,
          details.size,
          "index pointer",
        ),
      ) + archiveOffset;
    const entries = [];
    const placeholders = [];
    const visited = new Set();
    let indexBytes = 0;
    while (true) {
      if (visited.has(next) || visited.size >= 1024)
        throw new Error("XP3 index chain contains a cycle or too many links.");
      visited.add(next);
      const flag = (
        await readAt(handle, next, 1, details.size, "index flag")
      )[0];
      if (flag & ~0x81) throw new Error(`Unsupported XP3 index flags: ${flag}`);
      const compressed = Boolean(flag & 1);
      const sizes = await readAt(
        handle,
        next + 1,
        compressed ? 16 : 8,
        details.size,
        "index sizes",
      );
      const storedSize = uint64(sizes);
      const size = compressed ? uint64(sizes, 8) : storedSize;
      if (storedSize > maxIndexBytes || size > maxIndexBytes - indexBytes)
        throw new Error("XP3 index exceeds the metadata size limit.");
      const bodyOffset = next + 1 + sizes.length;
      const stored = await readAt(
        handle,
        bodyOffset,
        storedSize,
        details.size,
        "index",
      );
      const index = compressed
        ? inflateSync(stored, { maxOutputLength: Math.max(1, size) })
        : stored;
      if (index.length !== size)
        throw new Error("XP3 index decompressed size mismatch.");
      indexBytes += size;
      for (const chunk of chunks(index, "index")) {
        if (chunk.tag !== "File") continue;
        const entry = parseFile(chunk.body, details.size, archiveOffset);
        if (entry.placeholder) {
          placeholders.push(entry);
          continue;
        }
        if (entries.length >= maxFiles)
          throw new Error("XP3 file count exceeds the metadata limit.");
        entries.push(entry);
      }
      if (!(flag & 0x80)) break;
      next =
        uint64(
          await readAt(
            handle,
            bodyOffset + storedSize,
            8,
            details.size,
            "next index pointer",
          ),
        ) + archiveOffset;
    }
    assertUniquePaths(entries);
    const bytes = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (!Number.isSafeInteger(bytes))
      throw new Error("XP3 expanded size exceeds safe integer range.");
    return {
      path,
      archiveOffset,
      archiveBytes: details.size,
      indexBytes,
      bytes,
      files: entries.length,
      entries,
      placeholders,
    };
  } finally {
    await handle.close();
  }
}
