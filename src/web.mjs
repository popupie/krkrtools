import { rm } from "node:fs/promises";
import { asciiLower, newStaging, safeRelativePath } from "./files.mjs";
import { DEFAULT_MAX_BYTES } from "./archive/xp3.mjs";
import { resolveWebTextOptions } from "./text-encoding.mjs";
import { planWebExport } from "./web/project.mjs";
import {
  prepareGameAssets,
  inspectGameAssets,
  finalizeGameAssets,
} from "./web/assets.mjs";
import { installKagCompatibility } from "./web/compatibility.mjs";
import {
  resolveBrowserRuntime,
  installBrowserRuntime,
} from "./web/runtime.mjs";
import { publishWebExport } from "./web/layout.mjs";
import { writeExportMetadata } from "./web/metadata.mjs";

export async function convertToWeb(
  sourceDir,
  outputPath,
  {
    separate = true,
    runtimeDir,
    runtimeCacheDir,
    ruffleDir,
    offline = false,
    onRuntimeProgress,
    resourcesDir,
    chooseArchiveOrder,
    chooseRemoveArchives,
    confirmChecksumMismatch,
    encoding = "Shift_JIS",
    gameId,
    entry = "startup.tjs",
    args = [],
    archiveLookup = "auto",
    compatibility = "auto",
    maxBytes = DEFAULT_MAX_BYTES,
    textEncoding = "auto",
    textSource = "auto",
    chooseEncoding,
    onProgress,
    onPlan,
    onPluginReport,
    onTextWrite,
  } = {},
) {
  if (typeof separate !== "boolean")
    throw new Error("separate must be true or false.");
  if (!["auto", "path", "basename"].includes(archiveLookup))
    throw new Error("--archive-lookup must be auto, path or basename.");
  if (!["auto", "none", "kag3"].includes(compatibility))
    throw new Error("--compat must be auto, none or kag3.");
  if (!/^[A-Za-z0-9_-]+$/u.test(encoding))
    throw new Error("Invalid script encoding name.");
  const textOptions = resolveWebTextOptions({ textEncoding, textSource });
  entry = safeRelativePath(entry);
  if (/\s/u.test(entry))
    throw new Error(
      "The upstream startup-argument parser does not support spaces in the entry path.",
    );
  if (
    args.some(
      (arg) =>
        !/^-[^\s\x00-\x1f]+$/u.test(arg) ||
        /^-(?:appname|orgname|webbase|webmanifest|datapath|startup|readencoding)(?:=|$)/iu.test(
          arg,
        ),
    )
  )
    throw new Error(
      "Extra runtime arguments must be single option tokens; save identity and launch paths are controlled by the exporter.",
    );
  const project = await planWebExport(sourceDir, outputPath, {
    separate,
    gameId,
    entry,
    args,
    archiveLookup,
    compatibility,
    maxBytes,
    chooseArchiveOrder,
    chooseRemoveArchives,
  });
  const {
    source,
    destination,
    id,
    saveStorage,
    plan,
    launchArgs,
    looseAssets,
    removalKeptReason,
  } = project;
  ({ compatibility, archiveLookup } = plan);
  const { output, staging } = await newStaging(
    destination,
    separate ? source : undefined,
  );
  try {
    onPlan?.(plan);
    const assets = await prepareGameAssets({
      staging,
      project,
      entry,
      maxBytes,
      onProgress,
      confirmChecksumMismatch,
    });
    plan.archiveFilters = assets.archiveFilters;
    const pluginReport = await inspectGameAssets(assets);
    plan.plugins = pluginReport;
    onPluginReport?.(pluginReport);

    const browserRuntime = await resolveBrowserRuntime({
      source,
      runtimeDir,
      runtimeCacheDir,
      offline,
      onRuntimeProgress,
      resourcesDir,
      compatibility,
      ruffleDir,
      manifestEntries: assets.manifestEntries,
      pluginReport,
    });
    const { resolvedRuntime, flash } = browserRuntime;
    let launchEntry = asciiLower(entry);
    let startupOptions = null;
    if (compatibility === "kag3") {
      ({ launchEntry, startupOptions } = await installKagCompatibility({
        staging,
        assets,
        entry,
        launchArgs,
        encoding,
        flash,
        saveStorage,
      }));
      if (startupOptions) plan.startupOptions = startupOptions;
    }
    const gameAssets = await finalizeGameAssets({
      staging,
      assets,
      entry,
      textOptions,
      chooseEncoding,
      onTextWrite,
    });
    const { files, revision, gameRoot, textConversion } = gameAssets;
    const runtimeOutput = await installBrowserRuntime({
      staging,
      browserRuntime,
      compatibility,
      id,
      launchArgs,
      gameRoot,
      revision,
      saveStorage,
      launchEntry,
      encoding,
    });
    const metadata = await writeExportMetadata({
      staging,
      project,
      assets,
      gameAssets,
      browserRuntime,
      runtimeOutput,
      entry,
      launchEntry,
      startupOptions,
      separate,
      pluginReport,
    });
    await publishWebExport({ staging, output, project, assets });
    return {
      output,
      files: files.length,
      bytes: metadata.runtime.files.reduce((sum, file) => sum + file.bytes, 0),
      gameBytes: files.reduce((sum, file) => sum + file.bytes, 0),
      projectId: id,
      revision,
      runtime: resolvedRuntime,
      plan,
      looseAssets,
      removalKeptReason:
        removalKeptReason ??
        (assets.desktopData
          ? undefined
          : "the extracted files could not be used as desktop data/"),
      archivesReplaced: Boolean(assets.desktopData),
      ...(textConversion
        ? {
            textConversion: {
              ...textConversion,
              report:
                textConversion.converted || textConversion.skipped
                  ? "text-encoding-report.json"
                  : undefined,
            },
          }
        : {}),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
