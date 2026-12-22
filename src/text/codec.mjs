const decoders = new Map([
  ["utf8", new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })],
  ["cp932", new TextDecoder("shift_jis", { fatal: true, ignoreBOM: true })],
  ["utf16le", new TextDecoder("utf-16le", { fatal: true, ignoreBOM: true })],
  ["utf16be", new TextDecoder("utf-16be", { fatal: true, ignoreBOM: true })],
]);
const byteOrderMarks = [
  { bytes: Buffer.from([0xef, 0xbb, 0xbf]), encoding: "utf8" },
  { bytes: Buffer.from([0xff, 0xfe]), encoding: "utf16le" },
  { bytes: Buffer.from([0xfe, 0xff]), encoding: "utf16be" },
];
const controlCharacters = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/u;

export const TEXT_ENCODING_TARGETS = ["auto", "preserve", "cp932", "utf8"];
export const TEXT_SOURCE_TARGETS = ["auto", "cp932", "utf8"];

const decoder = new TextDecoder("shift_jis", { fatal: false });
let reverseMap;

function addMapping(map, bytes) {
  const text = decoder.decode(Buffer.from(bytes));
  if (text && !text.includes("\ufffd") && !map.has(text))
    map.set(text, Buffer.from(bytes));
}

function shiftJisMap() {
  if (reverseMap) return reverseMap;
  const map = new Map();
  for (let byte = 0; byte <= 0xff; byte += 1) addMapping(map, [byte]);
  const leads = [
    ...Array.from({ length: 0x9f - 0x81 + 1 }, (_, index) => 0x81 + index),
    ...Array.from({ length: 0xfc - 0xe0 + 1 }, (_, index) => 0xe0 + index),
  ];
  for (const lead of leads) {
    for (let trail = 0x40; trail <= 0xfc; trail += 1) {
      if (trail !== 0x7f) addMapping(map, [lead, trail]);
    }
  }
  reverseMap = map;
  return map;
}

export function encodeShiftJis(value) {
  const map = shiftJisMap();
  const chunks = [];
  for (const character of value) {
    const bytes = map.get(character);
    if (!bytes)
      throw new Error(
        `Character ${JSON.stringify(character)} cannot be encoded as Shift JIS.`,
      );
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export function hasUnicodeBom(bytes) {
  return byteOrderMarks.some(({ bytes: marker }) =>
    bytes.subarray(0, marker.length).equals(marker),
  );
}

export function resolveWebTextOptions({
  textEncoding = "auto",
  textSource = "auto",
} = {}) {
  if (!TEXT_ENCODING_TARGETS.includes(textEncoding)) {
    throw new Error(
      `Text encoding must be auto, preserve, cp932, or utf8 (got ${JSON.stringify(textEncoding)}).`,
    );
  }
  if (!TEXT_SOURCE_TARGETS.includes(textSource)) {
    throw new Error(
      `Text source encoding must be auto, cp932, or utf8 (got ${JSON.stringify(textSource)}).`,
    );
  }
  const target = textEncoding === "auto" ? "utf8" : textEncoding;
  if (target === "preserve" && textSource !== "auto") {
    throw new Error("--text-source requires --text-encoding cp932 or utf8.");
  }
  return {
    textEncoding: target,
    textSource,
    automatic: textEncoding === "auto",
  };
}

function decodeText(bytes, encoding) {
  try {
    const text = decoders.get(encoding).decode(bytes);
    if (!controlCharacters.test(text)) return text;
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  return undefined;
}

export function encodeTextLosslessly(text, target) {
  if (!["utf8", "cp932"].includes(target))
    throw new Error("Text output encoding must be utf8 or cp932.");
  const bytes =
    target === "utf8" ? Buffer.from(text, "utf8") : encodeShiftJis(text);
  if (decodeText(bytes, target) !== text)
    throw new Error(`Characters do not round-trip through ${target}.`);
  return bytes;
}

export function detectText(bytes, source) {
  const bom = byteOrderMarks.find(({ bytes: marker }) =>
    bytes.subarray(0, marker.length).equals(marker),
  );
  if (bom && (source === "auto" || source === bom.encoding)) {
    const text = decodeText(bytes.subarray(bom.bytes.length), bom.encoding);
    return { text, encoding: bom.encoding, reason: "invalid Unicode text" };
  }
  if (source !== "auto") {
    return {
      text: decodeText(bytes, source),
      encoding: source,
      reason: `invalid ${source} text`,
    };
  }
  const utf8 = decodeText(bytes, "utf8");
  const cp932 = decodeText(bytes, "cp932");
  if (utf8 !== undefined && cp932 !== undefined && utf8 !== cp932) {
    return { utf8, cp932, reason: "ambiguous between CP932 and UTF-8" };
  }
  if (utf8 !== undefined) return { text: utf8, encoding: "utf8" };
  if (cp932 !== undefined) return { text: cp932, encoding: "cp932" };
  return { reason: "binary or unsupported text encoding" };
}
