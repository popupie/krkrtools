import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { copyAndHash, hashFile, pathKey } from "../files.mjs";
import { detectGamePlugins } from "../inspect/plugins.mjs";
import { decodeTextStream } from "../text-stream.mjs";
import { convertTextFiles } from "../text-encoding.mjs";
import { IGNORED_ROOTS } from "./project.mjs";
import {
  createAssetInstaller,
  installArchiveAssets,
} from "./asset-install.mjs";

export const MAX_SCRIPT_BYTES = 16 * 1024 * 1024;

async function rejectArchiveReferences(files, root) {
  for (const file of files) {
    if (!/\.(?:tjs|ks)$/iu.test(file.path)) continue;
    if (file.size > MAX_SCRIPT_BYTES)
      throw new Error(
        `Script exceeds the 16 MiB inspection limit: ${file.path}`,
      );
    const raw = await readFile(join(root, file.path));
    const text =
      raw[0] === 0xff && raw[1] === 0xfe
        ? raw.subarray(2).toString("utf16le")
        : raw[0] === 0xfe && raw[1] === 0xff
          ? Buffer.from(raw.subarray(2)).swap16().toString("utf16le")
          : raw.toString("latin1");
    // Preserve strings and line positions while ignoring disabled example code.
    const code = text.replace(
      /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu,
      (match, quote) => quote ?? match.replace(/[^\r\n]/gu, " "),
    );
    // KAG also contains archive discovery code ending in ".xp3>". It safely
    // skips absent archives; reject only literal references to an inner file.
    for (const match of code.matchAll(
      /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu,
    )) {
      if (!/\.xp3\s*>[^\r\n]/iu.test(match[0].slice(1, -1))) continue;
      const line = code.slice(0, match.index).split(/\r\n|\r|\n/u).length;
      throw new Error(
        `Archive-qualified storage reference in ${file.path}:${line}: ${match[0].slice(0, 200)}. ` +
          "Web export merges XP3 files and cannot preserve this archive-specific lookup.",
      );
    }
  }
}

export async function prepareGameAssets({
  staging,
  project,
  entry,
  separate,
  maxBytes,
  onProgress,
}) {
  const { allFiles, parsed, desktopArchiveCandidates, loose } = project;
  let { expandedBytes } = project;
  const payload = join(staging, ".payload");
  await mkdir(payload);
  const { manifestEntries, install } = createAssetInstaller(payload);
  const nativePlugins = allFiles
    .filter(
      (file) =>
        /\.(?:dll|tpm)$/iu.test(file.path) &&
        !IGNORED_ROOTS.has(file.path.split("/")[0].toLowerCase()),
    )
    .map((file) => ({
      path: file.path,
      source: `loose:${file.path}`,
      bytes: file.size,
    }));
  const scriptAdaptations = [];
  const { filenameMappings, patchOverrides, archiveFilters } =
    await installArchiveAssets({
      staging,
      project,
      maxBytes,
      onProgress,
      manifestEntries,
      install,
      nativePlugins,
    });
  let desktopData;
  if (
    desktopArchiveCandidates.length &&
    !filenameMappings.length &&
    !nativePlugins.some((file) => !file.source.startsWith("loose:")) &&
    manifestEntries.has("startup.tjs")
  ) {
    desktopData = join(staging, ".desktop-data");
    await mkdir(desktopData);
    // Save the original archive-derived files before browser-specific
    // script and encoding changes. Unmodified assets share disk space.
    for (const file of manifestEntries.values()) {
      await copyAndHash(
        join(payload, file.path),
        join(desktopData, file.path),
        {
          linkSource: true,
        },
      );
    }
  }
  // A loose project may keep its startup script directly in data/.
  const prefix =
    !parsed.length &&
    !loose.some((file) => pathKey(file.path) === pathKey(entry)) &&
    loose.some((file) => pathKey(file.path) === pathKey(`data/${entry}`))
      ? "data/"
      : "";
  for (const file of loose) {
    if (prefix && !file.path.startsWith(prefix)) continue;
    await install(
      prefix ? file.path.slice(prefix.length) : file.path,
      file.full,
      `loose:${file.path}`,
      { linkSource: !separate },
    );
  }
  // Normalize standard encoded source before preflight and compatibility
  // transforms. Unpack keeps the original inner text-stream bytes intact.
  const decodedScript = join(staging, "decoded-script.tjs");
  for (const file of [...manifestEntries.values()]) {
    if (!/\.(?:tjs|ks)$/iu.test(file.path)) continue;
    if (file.bytes > MAX_SCRIPT_BYTES)
      throw new Error(
        `Script exceeds the 16 MiB inspection limit: ${file.path}`,
      );
    const raw = await readFile(join(payload, file.path));
    const decoded = decodeTextStream(raw, {
      maxBytes: Math.min(
        MAX_SCRIPT_BYTES,
        maxBytes - expandedBytes + file.bytes,
      ),
    });
    if (decoded === raw) continue;
    expandedBytes += decoded.length - file.bytes;
    await writeFile(decodedScript, decoded);
    scriptAdaptations.push({
      path: file.path,
      adapter: `kirikiri-text-mode-${raw[2]}`,
      originalSha256: file.sha256,
    });
    // Replacing the payload entry unlinks it before writing adapted bytes.
    await install(file.path, decodedScript, file.source, {
      allowOverride: true,
    });
  }
  await rm(decodedScript, { force: true });
  return {
    payload,
    manifestEntries,
    install,
    nativePlugins,
    filenameMappings,
    patchOverrides,
    scriptAdaptations,
    archiveFilters,
    desktopData,
  };
}

export async function inspectGameAssets({
  payload,
  manifestEntries,
  nativePlugins,
}) {
  const pluginReport = await detectGamePlugins({
    files: [...manifestEntries.values()].map((file) => ({
      path: file.path,
      full: join(payload, file.path),
      size: file.bytes,
      source: file.source.startsWith("loose:")
        ? file.source.slice(6)
        : `${file.source}>${file.path}`,
    })),
    nativeFiles: nativePlugins.map((file) => ({
      path: file.path,
      size: file.bytes,
      source: file.source.startsWith("loose:")
        ? file.source.slice(6)
        : `${file.source}>${file.path}`,
    })),
  });
  pluginReport.scope =
    "merged game scripts before compatibility adaptations; selected archives only";
  return pluginReport;
}

export async function finalizeGameAssets({
  staging,
  assets,
  entry,
  textOptions,
  chooseEncoding,
  onTextWrite,
}) {
  const { payload, manifestEntries } = assets;
  // Convert .txt assets in the payload before the manifest is built.
  let textConversion;
  if (textOptions.textEncoding !== "preserve") {
    const txtFiles = [...manifestEntries.values()]
      .filter((file) => /\.txt$/iu.test(file.path))
      .map((file) => join(payload, file.path));
    if (txtFiles.length) {
      textConversion = await convertTextFiles(txtFiles, textOptions, {
        chooseEncoding,
        write: onTextWrite,
        save: async (path, bytes) => {
          const rel = relative(payload, path).split(sep).join("/");
          await rm(path, { force: true });
          await writeFile(path, bytes);
          const hash = await hashFile(path);
          const entry = manifestEntries.get(pathKey(rel));
          if (entry) {
            entry.bytes = hash.bytes;
            entry.sha256 = hash.sha256;
          }
        },
      });
    }
  }
  const files = [...manifestEntries.values()].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  if (!files.some((file) => pathKey(file.path) === pathKey(entry)))
    throw new Error(
      `No ${entry} was found in the exported game. Select the correct source folder or --entry.`,
    );
  await rejectArchiveReferences(
    files.map((file) => ({ ...file, size: file.bytes })),
    payload,
  );
  const revision = createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex")
    .slice(0, 24);
  const gameRoot = `gamedata/${revision}`;
  await mkdir(join(staging, "gamedata"));
  await rename(payload, join(staging, gameRoot));
  const paths = files.map((file) => file.path);
  if (paths.includes("krkrz_files.json"))
    throw new Error("Game uses the reserved krkrz_files.json manifest name.");
  await writeFile(
    join(staging, gameRoot, "krkrz_files.json"),
    `${JSON.stringify(paths)}\n`,
  );
  await writeFile(
    join(staging, "asset_manifest.json"),
    `${JSON.stringify({ version: 1, engine: "kirikiri", revision, root: `${gameRoot}/`, files, bytes: files.reduce((sum, file) => sum + file.bytes, 0) }, null, 2)}\n`,
  );

  return { files, revision, gameRoot, textConversion };
}
