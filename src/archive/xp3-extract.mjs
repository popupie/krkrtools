import { createReadStream } from "node:fs";
import { lstat, mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createInflate, inflateSync } from "node:zlib";
import { extractionPaths, writePathMap } from "./paths.mjs";
import {
  DEFAULT_MAX_BYTES,
  BLOCK_BYTES,
  adler32,
  readAt,
  writeAt,
} from "./xp3-format.mjs";

function xorBytes(bytes, key) {
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= key;
}

function checksumError(entry) {
  return new Error(
    `XP3 checksum/size mismatch: ${entry.path} (corrupt data or an unsupported game filter; supported hash-XOR decoding did not validate).`,
  );
}

function hasMissingChecksum(entry) {
  return entry.flags === 0 && entry.adler32 === 0;
}

// KiriKiri's example xp3enc/xp3dec filter XORs decompressed bytes with the
// low byte of the original Adler-32. Try it only after plain validation fails.
function filterKey(entry) {
  return entry.protected ? entry.adler32 & 0xff : 0;
}

async function decodeExtractedFile(handle, entry) {
  const key = filterKey(entry);
  if (!key) throw checksumError(entry);
  const buffer = Buffer.alloc(Math.min(BLOCK_BYTES, entry.size));
  let position = 0,
    checksum = 1;
  while (position < entry.size) {
    const length = Math.min(buffer.length, entry.size - position);
    const { bytesRead } = await handle.read(buffer, 0, length, position);
    if (!bytesRead)
      throw new Error(`Truncated extracted XP3 file: ${entry.path}`);
    const bytes = buffer.subarray(0, bytesRead);
    xorBytes(bytes, key);
    checksum = adler32(bytes, checksum);
    await writeAt(handle, bytes, position);
    position += bytesRead;
  }
  if (checksum !== entry.adler32) throw checksumError(entry);
}

// Read bounded metadata scripts for inspection.
export async function readXp3Entry(
  archive,
  entry,
  { maxBytes = 512 * 1024 } = {},
) {
  if (
    entry.size > maxBytes ||
    entry.storedSize > maxBytes + 64 * 1024 ||
    entry.segments.length > 4096
  )
    throw new Error(`Script exceeds the inspection limit: ${entry.path}`);
  if (entry.flags & 0x7fffffff)
    throw new Error(`Unsupported XP3 file flags: ${entry.path}`);
  const handle = await open(archive.path, "r");
  try {
    const { size } = await handle.stat();
    if (size !== archive.archiveBytes)
      throw new Error("Archive changed after inspection.");
    const parts = [];
    let total = 0;
    for (const segment of entry.segments) {
      const stored = await readAt(
        handle,
        segment.offset,
        segment.storedSize,
        size,
        "script segment",
      );
      const bytes =
        segment.encoding === 1
          ? inflateSync(stored, { maxOutputLength: Math.max(1, segment.size) })
          : stored;
      if (bytes.length !== segment.size || total > maxBytes - bytes.length)
        throw new Error(`XP3 script segment size mismatch: ${entry.path}`);
      parts.push(bytes);
      total += bytes.length;
    }
    const bytes = Buffer.concat(parts, total);
    if (total !== entry.size) throw checksumError(entry);
    if (!hasMissingChecksum(entry) && adler32(bytes) !== entry.adler32) {
      const key = filterKey(entry);
      if (!key) throw checksumError(entry);
      xorBytes(bytes, key);
      if (adler32(bytes) !== entry.adler32) throw checksumError(entry);
    }
    return bytes;
  } finally {
    await handle.close();
  }
}

export async function extractXp3To(
  archive,
  root,
  { maxBytes = DEFAULT_MAX_BYTES, onProgress, confirmChecksumMismatch } = {},
) {
  if (archive.bytes > maxBytes)
    throw new Error(
      `Expanded archive exceeds the ${maxBytes}-byte extraction limit.`,
    );
  if (archive.entries.some((entry) => entry.flags & 0x7fffffff))
    throw new Error("Unsupported XP3 file flags; no extraction was started.");
  const paths = extractionPaths(archive.entries);
  const details = await lstat(archive.path);
  if (details.size !== archive.archiveBytes)
    throw new Error("Archive changed after inspection.");
  const filters = [];
  for (let i = 0; i < archive.entries.length; i++) {
    const entry = archive.entries[i];
    const skipChecksum = hasMissingChecksum(entry);
    const target = join(root, ...paths[i].extracted.split("/"));
    await mkdir(dirname(target), { recursive: true });
    const output = await open(target, "wx+");
    let written = 0;
    let checksum = 1;
    try {
      for (const segment of entry.segments) {
        let segmentBytes = 0;
        const source = segment.storedSize
          ? createReadStream(archive.path, {
              start: segment.offset,
              end: segment.offset + segment.storedSize - 1,
            })
          : Readable.from([]);
        const meter = new Transform({
          transform(bytes, encoding, callback) {
            segmentBytes += bytes.length;
            if (segmentBytes > segment.size)
              return callback(
                new Error(
                  `Segment expands beyond declared size: ${entry.path}`,
                ),
              );
            if (!skipChecksum) checksum = adler32(bytes, checksum);
            callback(null, bytes);
          },
        });
        const sink = new Writable({
          write(bytes, encoding, callback) {
            writeAt(output, bytes, written).then(() => {
              written += bytes.length;
              callback();
            }, callback);
          },
        });
        await pipeline(
          ...[
            source,
            ...(segment.encoding === 1 ? [createInflate()] : []),
            meter,
            sink,
          ],
        );
        if (segmentBytes !== segment.size)
          throw new Error(`Segment size mismatch: ${entry.path}`);
      }
      if (written !== entry.size) throw checksumError(entry);
      if (!skipChecksum && checksum !== entry.adler32) {
        if (entry.flags === 0) {
          const accepted = await confirmChecksumMismatch?.({
            archive: archive.path,
            path: entry.path,
          });
          if (accepted !== true)
            throw new Error(`XP3 checksum mismatch for ${entry.path}.`);
        } else {
          await decodeExtractedFile(output, entry);
          let filter = filters.find((filter) => filter.id === "xor-adler32");
          if (!filter)
            filters.push((filter = { id: "xor-adler32", files: 0, bytes: 0 }));
          filter.files++;
          filter.bytes += entry.size;
        }
      }
    } finally {
      await output.close();
    }
    onProgress?.({ path: entry.path, completed: i + 1, total: archive.files });
  }
  const renamedFiles = await writePathMap(root, paths);
  return {
    files: archive.files,
    bytes: archive.bytes,
    renamedFiles,
    paths,
    filters,
  };
}
