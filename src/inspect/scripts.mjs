import { open } from "node:fs/promises";
import { basename } from "node:path";
import { readXp3Entry } from "../archive/xp3.mjs";
import { decodeTextStream } from "../text-stream.mjs";

const MAX_SCRIPT = 512 * 1024;
const MAX_SCRIPT_BYTES = 4 * 1024 ** 2;
const MAX_SCRIPTS = 32;
const SCRIPT_NAMES = [
  "initialize.tjs",
  "startup.tjs",
  "kagversion.tjs",
  "version.tjs",
  "kag.tjs",
  "kag3.tjs",
  "bootstrap.tjs",
  "init.tjs",
  "main.tjs",
  "mainwindow.tjs",
  "messagelayer.tjs",
];

export function decodeScript(bytes) {
  bytes = decodeTextStream(bytes, { maxBytes: MAX_SCRIPT });
  let encoding;
  if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = "utf-16le";
  else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = "utf-16be";
  else {
    const sample = bytes.subarray(0, 256);
    let odd = 0,
      even = 0;
    for (let i = 0; i < sample.length; i++)
      if (!sample[i]) {
        if (i % 2) odd++;
        else even++;
      }
    if (odd > sample.length / 4) encoding = "utf-16le";
    else if (even > sample.length / 4) encoding = "utf-16be";
  }
  if (encoding) return new TextDecoder(encoding).decode(bytes);
  if (bytes.includes(0))
    throw new Error("Binary/compiled script cannot be classified as source.");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

export function inspectScript(bytes, source) {
  const text = decodeScript(bytes);
  // Preserve quoted strings while removing comments.
  const code = text.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu,
    (match, quoted) => quoted ?? " ".repeat(match.length),
  );
  const detections = [];
  const tokens = [
    ...code.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_]\w*|\S/gu),
  ].map((match) => match[0]);
  for (let i = 0; i < tokens.length - 2; i++) {
    if (
      !/^(?:kagVersion|kag_version)$/iu.test(tokens[i]) ||
      tokens[i + 1] !== "=" ||
      tokens[i - 1] === "/"
    )
      continue;
    const match = /^(["'])([0-9][A-Za-z0-9 ._()+-]{0,79})\1$/u.exec(
      tokens[i + 2],
    );
    if (!match) continue;
    const version = match[2].trim();
    const generation = /^([123])(?:\.|\s|$)/u.exec(version)?.[1];
    if (!generation) continue;
    detections.push({
      id: `kag${generation}`,
      name: `KAG${generation}`,
      version,
      source,
      evidence: [
        {
          field: "script declaration",
          value: `${tokens[i]} = ${tokens[i + 2]}`,
        },
      ],
    });
  }
  // Structural fallback identifies KAG without inventing a release number.
  const structure = code.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, " ");
  if (
    !detections.length &&
    /\bclass\s+KAGWindow\s+extends\s+Window\b/u.test(structure)
  )
    detections.push({
      id: "kag",
      name: "KAG (generation unknown)",
      version: null,
      source,
      evidence: [
        { field: "script class", value: "class KAGWindow extends Window" },
      ],
    });
  return detections;
}

export async function inspectGameScripts(files, archives) {
  const frameworks = [];
  const warnings = [];
  const candidates = files
    .filter((file) => SCRIPT_NAMES.includes(basename(file.path).toLowerCase()))
    .map((file) => ({ ...file, source: file.path }));
  for (const archive of archives) {
    for (const entry of archive.entries)
      if (SCRIPT_NAMES.includes(basename(entry.path).toLowerCase()))
        candidates.push({
          path: entry.path,
          size: entry.size,
          archive,
          entry,
          source: `${archive.source ?? basename(archive.path)}>${entry.path}`,
        });
  }
  candidates.sort(
    (a, b) =>
      SCRIPT_NAMES.indexOf(basename(a.path).toLowerCase()) -
        SCRIPT_NAMES.indexOf(basename(b.path).toLowerCase()) ||
      a.source.localeCompare(b.source, "en"),
  );
  let scriptsRead = 0,
    scriptBytes = 0,
    candidatesSeen = 0;
  for (const file of candidates) {
    if (++candidatesSeen > 128) {
      warnings.push("Only the first 128 candidate scripts were considered.");
      break;
    }
    if (file.size > MAX_SCRIPT) {
      warnings.push(
        `${file.source}: Script exceeds the 512 KiB inspection limit.`,
      );
      continue;
    }
    if (
      scriptsRead >= MAX_SCRIPTS ||
      scriptBytes + file.size > MAX_SCRIPT_BYTES
    ) {
      warnings.push("Script inspection stopped at 32 scripts or 4 MiB.");
      break;
    }
    scriptsRead++;
    scriptBytes += file.size;
    try {
      let bytes;
      if (file.archive)
        bytes = await readXp3Entry(file.archive, file.entry, {
          maxBytes: MAX_SCRIPT,
        });
      else {
        const handle = await open(file.full, "r");
        try {
          if ((await handle.stat()).size !== file.size)
            throw new Error("Script changed after inspection.");
          bytes = Buffer.alloc(file.size);
          let done = 0;
          while (done < bytes.length) {
            const result = await handle.read(
              bytes,
              done,
              bytes.length - done,
              done,
            );
            if (!result.bytesRead) throw new Error("Truncated script.");
            done += result.bytesRead;
          }
        } finally {
          await handle.close();
        }
      }
      const decoded = decodeTextStream(bytes, {
        maxBytes: Math.min(
          MAX_SCRIPT,
          MAX_SCRIPT_BYTES - scriptBytes + file.size,
        ),
      });
      scriptBytes += Math.max(0, decoded.length - bytes.length);
      frameworks.push(...inspectScript(decoded, file.source));
    } catch (error) {
      warnings.push(`${file.source}: ${error.message}`);
    }
  }
  return { frameworks, warnings, scriptsRead, scriptBytes };
}
