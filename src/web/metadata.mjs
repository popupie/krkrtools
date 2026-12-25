import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { WEB_EXPORT_VERSION } from "../constants.mjs";
import { asciiLower } from "../files.mjs";
import { SHARED_DATA_ROOT } from "./shared-data.mjs";
import {
  textConversionReport,
  writeTextEncodingReport,
} from "../text-encoding.mjs";

export async function writeExportMetadata({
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
}) {
  const { source, id, saveStorage, selection, plan, launchArgs } = project;
  const { archiveLookup, compatibility, framework } = plan;
  const {
    nativePlugins,
    filenameMappings,
    patchOverrides,
    scriptAdaptations,
    archiveFilters,
  } = assets;
  const { gameRoot, textConversion } = gameAssets;
  const { resolvedRuntime, runtime, flash } = browserRuntime;
  const { runtimeHashes, runtimeHash, flashPatch } = runtimeOutput;
  const metadata = {
    format: "krkrtools-web-export",
    version: 1,
    exportVersion: WEB_EXPORT_VERSION,
    title: basename(source),
    engine: "kirikiri",
    projectId: id,
    layout: separate ? "separate" : "combined",
    runtime: {
      backend: "krkrz-web",
      buildHash: runtimeHash,
      files: runtimeHashes,
      jspi: runtime.jspi,
      args: launchArgs,
      source: resolvedRuntime.source,
    },
    data: {
      delivery: "files",
      manifest: "asset_manifest.json",
      root: gameRoot,
      entry: launchEntry,
      originalEntry: asciiLower(entry),
      archives: plan.archives,
      archiveSelection: selection.mode,
      archiveLookup,
    },
    conversion: {
      compatibility,
      framework,
      filenameMappings,
      patchOverrides,
      archiveFilters,
      scriptAdaptations,
      startupOptions,
      plugins: {
        detection: pluginReport,
        catalog:
          compatibility === "kag3" ? "_krkrtools/plugin-catalog.tjs" : null,
        flash: flash
          ? { ...flash.source, patch: flashPatch, lazy: true }
          : null,
      },
      omittedNativeFiles: nativePlugins,
    },
    saves: {
      backend: "IDBFS",
      storage: saveStorage,
      org: "krkrtools",
      app: id,
    },
    capabilities: {
      textOverlay: compatibility === "kag3",
      playerSaveTransfer: false,
    },
  };
  await writeFile(
    join(staging, "browser-game.json"),
    `${JSON.stringify(metadata, null, 2)}\n`,
  );
  if (textConversion?.converted || textConversion?.skipped) {
    const report = textConversionReport(textConversion);
    await writeTextEncodingReport(report, {
      save: async (name, bytes) => {
        await writeFile(join(staging, name), bytes);
      },
    });
  }
  await writeFile(
    join(staging, "README.txt"),
    [
      separate
        ? "Prepared by krkrtools. Serve this folder with krkrtools serve (COOP/COEP required)."
        : "Prepared by krkrtools. Serve the game folder with krkrtools serve (COOP/COEP required).",
      ...(gameRoot === SHARED_DATA_ROOT
        ? [
            "Keep web/ and data/ together. For a static host or another player, serve the game folder and open web/index.html.",
          ]
        : []),
      "Game resources load individually. Native plugins and archive-qualified scripts need compatible adaptations.",
      "Saves use the supplied runtime's IDBFS implementation and belong to this browser origin and game ID.",
      compatibility === "kag3"
        ? "Game controls provide KAG menu commands, checkpoint-aware save/load and selectable MessageLayer text. Games with custom save screens should use those screens."
        : "This export does not include browser text-overlay controls.",
      "Player save-transfer integration is not included. Keep the runtime's licenses with this export.",
      "",
    ].join("\n"),
  );
  return metadata;
}
