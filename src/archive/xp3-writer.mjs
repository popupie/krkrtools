import { open } from "node:fs/promises";
import { extname } from "node:path";
import { deflateSync } from "node:zlib";
import {
  XP3_MAGIC,
  MAX_INDEX_BYTES,
  BLOCK_BYTES,
  adler32,
  u64,
  readAt,
  writeAt,
} from "./xp3-format.mjs";

const STORED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tlg",
  ".ogg",
  ".opus",
  ".mp3",
  ".m4a",
  ".mp4",
  ".webm",
  ".mkv",
  ".xp3",
  ".zip",
  ".gz",
  ".7z",
]);

function fileChunk(entry) {
  const name = Buffer.from(entry.path, "utf16le");
  if (name.length / 2 > 65535)
    throw new Error("XP3 filename exceeds 65535 UTF-16 code units.");
  const info = Buffer.alloc(22 + name.length);
  info.writeBigUInt64LE(BigInt(entry.size), 4);
  info.writeBigUInt64LE(BigInt(entry.storedSize), 12);
  info.writeUInt16LE(name.length / 2, 20);
  name.copy(info, 22);
  const segments = Buffer.alloc(28 * entry.segments.length);
  entry.segments.forEach((segment, index) => {
    const offset = index * 28;
    segments.writeUInt32LE(segment.encoding, offset);
    segments.writeBigUInt64LE(BigInt(segment.offset), offset + 4);
    segments.writeBigUInt64LE(BigInt(segment.size), offset + 12);
    segments.writeBigUInt64LE(BigInt(segment.storedSize), offset + 20);
  });
  const hash = Buffer.alloc(4);
  hash.writeUInt32LE(entry.adler32);
  return chunkBuffer(
    "File",
    Buffer.concat([
      chunkBuffer("info", info),
      chunkBuffer("segm", segments),
      chunkBuffer("adlr", hash),
    ]),
  );
}

function chunkBuffer(tag, bytes) {
  return Buffer.concat([Buffer.from(tag), u64(bytes.length), bytes]);
}

// Write archive bytes to a caller-owned staging file.
export async function writeXp3(
  files,
  outputPath,
  { compress = true, level = 6, onProgress } = {},
) {
  const destination = await open(outputPath, "wx");
  const indexParts = [];
  let indexBytes = 0;
  let position = 19;
  try {
    await writeAt(destination, Buffer.concat([XP3_MAGIC, u64(0)]), 0);
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const entry = {
        path: file.path,
        size: 0,
        storedSize: 0,
        adler32: 1,
        segments: [],
      };
      const input = await open(file.full, "r");
      try {
        const originalStat = await input.stat();
        while (entry.size < originalStat.size) {
          const raw = await readAt(
            input,
            entry.size,
            Math.min(BLOCK_BYTES, originalStat.size - entry.size),
            originalStat.size,
            "source file",
          );
          const zipped =
            compress && !STORED_EXTENSIONS.has(extname(file.path).toLowerCase())
              ? deflateSync(raw, { level })
              : raw;
          const encoded = zipped.length < raw.length;
          const stored = encoded ? zipped : raw;
          await writeAt(destination, stored, position);
          entry.segments.push({
            encoding: encoded ? 1 : 0,
            offset: position,
            size: raw.length,
            storedSize: stored.length,
          });
          entry.adler32 = adler32(raw, entry.adler32);
          entry.size += raw.length;
          entry.storedSize += stored.length;
          position += stored.length;
        }
        if (!entry.segments.length)
          entry.segments.push({
            encoding: 0,
            offset: position,
            size: 0,
            storedSize: 0,
          });
        const finalStat = await input.stat();
        if (
          finalStat.size !== originalStat.size ||
          finalStat.mtimeMs !== originalStat.mtimeMs
        )
          throw new Error(`Source changed during packing: ${file.path}`);
      } finally {
        await input.close();
      }
      const part = fileChunk(entry);
      indexBytes += part.length;
      if (indexBytes > MAX_INDEX_BYTES)
        throw new Error("XP3 index exceeds the metadata size limit.");
      indexParts.push(part);
      onProgress?.({ path: file.path, completed: i + 1, total: files.length });
    }
    const index = Buffer.concat(indexParts);
    const candidate = compress ? deflateSync(index, { level }) : index;
    const zipped = candidate.length < index.length;
    const encoded = zipped ? candidate : index;
    await writeAt(
      destination,
      Buffer.concat([
        Buffer.from([zipped ? 1 : 0]),
        u64(encoded.length),
        ...(zipped ? [u64(index.length)] : []),
        encoded,
      ]),
      position,
    );
    await writeAt(destination, u64(position), 11);
    await destination.sync();
  } finally {
    await destination.close();
  }
}
