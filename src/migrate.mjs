import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { WEB_EXPORT_VERSION } from "./constants.mjs";
import {
  exists,
  hashFile,
  isInside,
  listFiles,
  safeRelativePath,
} from "./files.mjs";
import { generatedLauncherSource } from "./web/launcher.mjs";
import { adaptKagMessageText } from "./web/message-layer.mjs";
import { readKag3Source } from "./web/kag3-source.mjs";
import { upgradeSharedData } from "./web/migrate-shared.mjs";
import {
  assetRevision,
  browserVariantPath,
  BROWSER_VARIANT_DIR,
  SHARED_DATA_ROOT,
} from "./web/shared-data.mjs";
import {
  convertTextFiles,
  textConversionReport,
  writeTextEncodingReport,
} from "./text-encoding.mjs";

export const MIGRATION_STEPS = [
  {
    version: WEB_EXPORT_VERSION,
    description:
      "Consolidates unpacked combined exports and refreshes text encoding and KAG overlays.",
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
  saveAsset,
  sharedData,
) {
  const script = entries.get("_krkrtools/kag3.tjs");
  if (!script || !Array.isArray(metadata.runtime?.files) || !metadata.projectId)
    return;
  await requireInside(webDir, join(webDir, "lib"));
  const scriptPath = join(gameRoot, script.browserPath ?? script.path);
  await requireInside(gameRoot, scriptPath);
  const compatBytes = await readKag3Source();
  await saveAsset(scriptPath, compatBytes, script);

  for (const file of manifest.files) {
    if (basename(file.path).toLowerCase() !== "messagelayer.tjs") continue;
    const path = join(gameRoot, file.browserPath ?? file.path);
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
    await saveAsset(path, adapted.data, file);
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
  const cacheRevision = assetRevision(manifest.files);
  const launcher = generatedLauncherSource(
    metadata.projectId,
    runtimeHash,
    Boolean(metadata.runtime.jspi),
    metadata.runtime.args ?? [],
    "kag3",
    metadata.conversion?.plugins?.flash ? metadata.data.root : null,
    cacheRevision,
    sharedData,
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
  const { webDir: exportRoot, gameDir: targetDir } =
    await resolveExportTarget(exportDir);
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
  const layoutUpgraded = await upgradeSharedData(
    webDir,
    metadata,
    manifest,
    replaceExportFile,
  );
  const sharedData =
    manifest.root === SHARED_DATA_ROOT &&
    metadata.layout === "combined" &&
    metadata.data?.root === SHARED_DATA_ROOT &&
    basename(webDir) === "web";
  const gameDir = sharedData ? dirname(webDir) : targetDir;
  const rootPath =
    typeof manifest.root === "string" ? manifest.root.replace(/\/$/u, "") : "";
  const gameRoot = sharedData
    ? join(gameDir, "data")
    : join(webDir, manifestRelativePath(rootPath));
  if (!(await exists(gameRoot)))
    throw new Error(`Game data folder is missing: ${manifest.root}`);
  const canonicalGameRoot = await requireInside(
    sharedData ? gameDir : webDir,
    gameRoot,
  );
  if (canonicalGameRoot !== gameRoot)
    throw new Error("Game data folder must not be a symbolic link.");

  const entries = new Map(
    manifest.files.map((entry) => {
      const path = manifestRelativePath(entry.path);
      if (
        entry.browserPath !== undefined &&
        (!sharedData || entry.browserPath !== browserVariantPath(path))
      )
        throw new Error(`Invalid browser asset variant: ${entry.browserPath}`);
      return [path, entry];
    }),
  );
  const unusedVariants = [];
  const saveAsset = async (path, bytes, entry) => {
    if (sharedData) {
      const directory = join(gameRoot, BROWSER_VARIANT_DIR);
      if ((await requireInside(gameRoot, directory)) !== directory)
        throw new Error(
          "The browser variant directory must not be a symbolic link.",
        );
      const variant = browserVariantPath(entry.path);
      const original = join(gameRoot, entry.path);
      if (entry.browserPath && (await exists(original))) {
        await requireInside(gameRoot, original);
        const native = await hashFile(original);
        if (
          native.sha256 === createHash("sha256").update(bytes).digest("hex")
        ) {
          unusedVariants.push(join(gameRoot, variant));
          manifest.bytes += native.bytes - entry.bytes;
          Object.assign(entry, native);
          delete entry.browserPath;
          return;
        }
      }
      await replaceManifestAsset(
        join(gameRoot, variant),
        bytes,
        manifest,
        entry,
      );
      entry.browserPath = variant;
    } else await replaceManifestAsset(path, bytes, manifest, entry);
  };
  const txtFiles =
    textEncoding === "preserve"
      ? []
      : sharedData
        ? manifest.files
            .filter((file) => /\.txt$/iu.test(file.path))
            .map((file) => ({
              path: file.path,
              full: join(gameRoot, file.browserPath ?? file.path),
            }))
        : await collectTxtFiles(gameRoot);
  let textConversion;
  if (txtFiles.length) {
    if (sharedData) {
      for (const { full } of txtFiles) await requireInside(gameRoot, full);
    }
    const txtEntries = new Map(
      txtFiles.map((file) => [file.full, entries.get(file.path)]),
    );
    textConversion = await convertTextFiles(
      txtFiles.map((file) => file.full),
      { textEncoding, textSource },
      {
        chooseEncoding,
        write,
        save: (path, bytes) => saveAsset(path, bytes, txtEntries.get(path)),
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
      saveAsset,
      sharedData,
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
    layoutUpgraded ||
    previousVersion !== version ||
    (textConversion ? textConversion.converted > 0 : false);

  if (migrated) {
    if (sharedData) manifest.revision = assetRevision(manifest.files);
    const updated = { ...metadata, exportVersion: version };
    await replaceExportFile(
      manifestPath,
      Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
    );
    await replaceExportFile(
      join(webDir, "browser-game.json"),
      Buffer.from(`${JSON.stringify(updated, null, 2)}\n`),
    );
    for (const path of unusedVariants) await rm(path, { force: true });
  }
  return {
    outputDir: webDir,
    gameDir,
    previousVersion,
    version,
    migrated,
    layoutUpgraded,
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
