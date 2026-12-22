import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WEB_EXPORT_VERSION } from "./constants.mjs";
import { exists, isInside, listFiles, safeRelativePath } from "./files.mjs";
import { generatedLauncherSource } from "./web/launcher.mjs";
import { adaptKagMessageText } from "./web/message-layer.mjs";
import { readKag3Source } from "./web/kag3-source.mjs";
import {
  convertTextFiles,
  textConversionReport,
  writeTextEncodingReport,
} from "./text-encoding.mjs";

export const MIGRATION_STEPS = [
  {
    version: WEB_EXPORT_VERSION,
    description:
      "Refreshes text encoding, KAG glyph baselines, and native dialogue, speaker name and history overlays.",
  },
];

async function resolveExportTarget(input) {
  const root = resolve(input);
  if (await exists(join(root, "browser-game.json"))) {
    return { webDir: root, gameDir: root };
  }
  const webDir = join(root, "web");
  if (await exists(join(webDir, "browser-game.json"))) {
    return { webDir, gameDir: root };
  }
  throw new Error(
    "Not a krkrtools web export: pass the export folder or a combined game folder containing web/.",
  );
}

async function collectTxtFiles(root) {
  const files = [];
  for (const file of await listFiles(root)) {
    if (/\.txt$/iu.test(file.path)) files.push(file);
  }
  return files;
}

function manifestRelativePath(value) {
  if (typeof value !== "string" || safeRelativePath(value) !== value)
    throw new Error(`Invalid export asset path: ${JSON.stringify(value)}`);
  return value;
}

async function requireInside(root, path) {
  const actual = await realpath(path);
  if (!isInside(root, actual) || root === actual)
    throw new Error(`Export path escapes its directory: ${path}`);
  return actual;
}

async function replaceExportFile(path, bytes) {
  // Combined exports can contain hard links. Write an independent file.
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes, { flag: "wx" });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
  return {
    bytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

async function replaceManifestAsset(path, bytes, manifest, entry) {
  const updated = await replaceExportFile(path, bytes);
  if (entry) {
    manifest.bytes += updated.bytes - entry.bytes;
    Object.assign(entry, updated);
  }
}

async function refreshKagCompatibility(
  webDir,
  gameRoot,
  metadata,
  manifest,
  entries,
) {
  const script = entries.get("_krkrtools/kag3.tjs");
  if (!script || !Array.isArray(metadata.runtime?.files) || !metadata.projectId)
    return;
  await requireInside(webDir, join(webDir, "lib"));
  await requireInside(gameRoot, join(gameRoot, script.path));
  const compatBytes = await readKag3Source();
  await replaceManifestAsset(
    join(gameRoot, script.path),
    compatBytes,
    manifest,
    script,
  );

  for (const file of manifest.files) {
    if (basename(file.path).toLowerCase() !== "messagelayer.tjs") continue;
    const path = join(gameRoot, file.path);
    await requireInside(gameRoot, path);
    const adapted = adaptKagMessageText(await readFile(path));
    if (!adapted) continue;
    metadata.conversion ??= {};
    metadata.conversion.scriptAdaptations ??= [];
    metadata.conversion.scriptAdaptations.push({
      path: file.path,
      adapter: adapted.calls
        ? "kag-native-text-baseline"
        : "kag-message-text-overlay",
      originalSha256: file.sha256,
      calls: adapted.calls,
      commitHook: adapted.commitHook,
      directHook: adapted.directHook,
    });
    await replaceManifestAsset(path, adapted.data, manifest, file);
  }

  for (const name of ["kag3.mjs", "text-overlay.mjs", "kag3-bridge.mjs"]) {
    const path = `lib/${name}`;
    const bytes = await readFile(
      fileURLToPath(new URL(`./web/${name}`, import.meta.url)),
    );
    const entry = {
      path,
      ...(await replaceExportFile(join(webDir, path), bytes)),
    };
    const previous = metadata.runtime.files.findIndex(
      (file) => file.path === path,
    );
    if (previous < 0) metadata.runtime.files.push(entry);
    else metadata.runtime.files[previous] = entry;
  }
  const runtimeHash = createHash("sha256")
    .update(JSON.stringify(metadata.runtime.files))
    .digest("hex");
  const cacheRevision = createHash("sha256")
    .update(JSON.stringify(manifest.files))
    .digest("hex")
    .slice(0, 24);
  const launcher = generatedLauncherSource(
    metadata.projectId,
    runtimeHash,
    Boolean(metadata.runtime.jspi),
    metadata.runtime.args ?? [],
    "kag3",
    metadata.conversion?.plugins?.flash ? metadata.data.root : null,
    cacheRevision,
  );
  await replaceExportFile(
    join(webDir, "lib/launch.mjs"),
    Buffer.from(launcher),
  );
  metadata.runtime.buildHash = runtimeHash;
  // Keep the game ID and data paths stable when refreshing an imported game.
  // The launcher's new OPFS cache scope ensures old scripts are never reused.
}

export async function migrateWebExport({
  exportDir,
  textEncoding = "auto",
  textSource = "auto",
  chooseEncoding,
  write = () => {},
} = {}) {
  if (typeof exportDir !== "string" || !exportDir)
    throw new Error("--migrate needs an input path.");
  const { webDir: exportRoot, gameDir } = await resolveExportTarget(exportDir);
  const webDir = await realpath(exportRoot);
  const metadata = JSON.parse(
    await readFile(join(webDir, "browser-game.json"), "utf8"),
  );
  if (metadata?.format !== "krkrtools-web-export")
    throw new Error("Not a krkrtools web export.");
  const previousVersion =
    typeof metadata.exportVersion === "string" ? metadata.exportVersion : "1";
  const version = WEB_EXPORT_VERSION;

  const manifestPath = join(webDir, "asset_manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!Array.isArray(manifest?.files))
    throw new Error("The asset manifest has no files array.");
  const rootPath =
    typeof manifest.root === "string" ? manifest.root.replace(/\/$/u, "") : "";
  const gameRoot = join(webDir, manifestRelativePath(rootPath));
  if (!(await exists(gameRoot)))
    throw new Error(`Game data folder is missing: ${manifest.root}`);
  const canonicalGameRoot = await requireInside(webDir, gameRoot);
  if (canonicalGameRoot !== gameRoot)
    throw new Error("Game data folder must not be a symbolic link.");

  // Text pass: re-encode .txt assets in place. In a combined export the
  // files are hard links into the source game folder, so replace each
  // converted link with a real copy and leave the source untouched.
  const entries = new Map(
    manifest.files.map((entry) => [manifestRelativePath(entry.path), entry]),
  );
  const txtFiles =
    textEncoding === "preserve" ? [] : await collectTxtFiles(gameRoot);
  let textConversion;
  if (txtFiles.length) {
    const txtEntries = new Map(
      txtFiles.map((file) => [file.full, entries.get(file.path)]),
    );
    textConversion = await convertTextFiles(
      txtFiles.map((file) => file.full),
      { textEncoding, textSource },
      {
        chooseEncoding,
        write,
        save: async (path, bytes) => {
          await replaceManifestAsset(
            path,
            bytes,
            manifest,
            txtEntries.get(path),
          );
        },
      },
    );
  }

  if (previousVersion !== version) {
    await refreshKagCompatibility(
      webDir,
      gameRoot,
      metadata,
      manifest,
      entries,
    );
  }

  const report = textConversion
    ? textConversionReport(textConversion)
    : undefined;
  if (report?.files?.length)
    await writeTextEncodingReport(report, {
      save: async (name, bytes) => {
        await replaceExportFile(join(webDir, name), bytes);
      },
    });

  const migrated =
    previousVersion !== version ||
    (textConversion ? textConversion.converted > 0 : false);

  if (migrated) {
    const updated = { ...metadata, exportVersion: version };
    await replaceExportFile(
      manifestPath,
      Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    );
    await replaceExportFile(
      join(webDir, "browser-game.json"),
      Buffer.from(`${JSON.stringify(updated, null, 2)}\n`),
    );
  }
  return {
    outputDir: webDir,
    gameDir,
    previousVersion,
    version,
    migrated,
    textConversion: textConversion
      ? {
          ...textConversion,
          report: report?.files?.length
            ? "text-encoding-report.json"
            : undefined,
        }
      : undefined,
    format: metadata.format,
    layout: metadata.layout,
  };
}
