// ASCII script adaptations must preserve legacy encodings byte-for-byte.
// UTF-16 scripts use their original byte order; other scripts retain a
// one-to-one representation of their bytes in JavaScript strings.
export function scriptSource(raw) {
  if (raw[0] === 0xff && raw[1] === 0xfe) {
    return {
      text: raw.subarray(2).toString("utf16le"),
      encode: (value) =>
        Buffer.concat([raw.subarray(0, 2), Buffer.from(value, "utf16le")]),
      utf16: true,
    };
  }
  if (raw[0] === 0xfe && raw[1] === 0xff) {
    return {
      text: Buffer.from(raw.subarray(2)).swap16().toString("utf16le"),
      encode: (value) =>
        Buffer.concat([
          raw.subarray(0, 2),
          Buffer.from(value, "utf16le").swap16(),
        ]),
      utf16: true,
    };
  }
  return {
    text: raw.toString("latin1"),
    encode: (value) => Buffer.from(value, "latin1"),
    utf16: false,
  };
}
