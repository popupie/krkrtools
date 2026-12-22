// Shared constants for krkrtools.

export const WEB_EXPORT_VERSION = "2026.12.22";

export const PACK_MODES = [
  {
    name: "standard",
    label: "Zlib deflate compression (default)",
    compress: true,
    level: 6,
  },
  {
    name: "fast",
    label: "Zlib deflate, faster (level 1)",
    compress: true,
    level: 1,
  },
  {
    name: "best",
    label: "Zlib deflate, maximum compression (level 9)",
    compress: true,
    level: 9,
  },
  {
    name: "stored",
    label: "Store files without compression",
    compress: false,
    level: 0,
  },
];

export const DEFAULT_PACK_MODE = "standard";

export function packModeNames() {
  return PACK_MODES.map((mode) => mode.name);
}

export function resolvePackMode(name) {
  if (name === undefined || name === null || name === "")
    return PACK_MODES.find((mode) => mode.name === DEFAULT_PACK_MODE);
  const mode = PACK_MODES.find((entry) => entry.name === name);
  if (!mode)
    throw new Error(
      `Unknown pack mode: ${name}. Supported modes: ${packModeNames().join(", ")}.`,
    );
  return mode;
}
