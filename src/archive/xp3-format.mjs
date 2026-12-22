export const XP3_MAGIC = Buffer.from([
  0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01,
]);
export const MAX_INDEX_BYTES = 64 * 1024 * 1024;
export const MAX_FILES = 200_000;
export const DEFAULT_MAX_BYTES = 64 * 1024 ** 3;
export const BLOCK_BYTES = 1024 * 1024;

export function adler32(bytes, previous = 1) {
  let a = previous & 0xffff;
  let b = previous >>> 16;
  for (let start = 0; start < bytes.length; start += 5552) {
    const end = Math.min(bytes.length, start + 5552);
    for (let i = start; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

export function uint64(bytes, offset = 0) {
  const value = bytes.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new Error("XP3 offset or size exceeds safe integer range.");
  return Number(value);
}

export function u64(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes;
}

export function checkedRange(offset, length, size, label) {
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(length) ||
    offset < 0 ||
    length < 0 ||
    offset > size - length
  )
    throw new Error(`Invalid or truncated XP3 ${label}.`);
}

export async function readAt(handle, offset, length, size, label) {
  checkedRange(offset, length, size, label);
  const bytes = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const result = await handle.read(bytes, done, length - done, offset + done);
    if (!result.bytesRead) throw new Error(`Truncated XP3 ${label}.`);
    done += result.bytesRead;
  }
  return bytes;
}

export async function writeAt(handle, bytes, position) {
  let done = 0;
  while (done < bytes.length) {
    const result = await handle.write(
      bytes,
      done,
      bytes.length - done,
      position + done,
    );
    if (!result.bytesWritten) throw new Error("Could not write XP3 output.");
    done += result.bytesWritten;
  }
}
