import { convertToWeb } from "../web.mjs";
import { migrateWebExport } from "../migrate.mjs";
import {
  createArchiveOrderChooser,
  createChecksumMismatchChooser,
  createRemoveArchivesChooser,
} from "./archive-prompt.mjs";
import { inputWithOverride, limit } from "./options.mjs";

export async function runWebCommand(positional, options, { choose, write }) {
  const [input, output] = inputWithOverride(
    "web",
    positional,
    options.out,
    "out",
  );
  if (options.migrate) {
    if (output !== undefined || options.separate !== undefined)
      throw new Error(
        "--migrate updates the export in place. Omit --out and --separate.",
      );
    const result = await migrateWebExport({
      exportDir: input,
      textEncoding: options["text-encoding"],
      textSource: options["text-source"],
      chooseEncoding: choose,
    });
    const outputLine = `Output: ${result.outputDir}`;
    if (!result.migrated)
      return `Web export is already at version ${result.version}. No files were changed.\n${outputLine}`;
    if (result.layoutUpgraded)
      return `Migrated combined export to shared data/.\n${outputLine}`;
    if (result.previousVersion === result.version)
      return `Updated web export settings (web export version ${result.version}).\n${outputLine}`;
    return `Migrated web export from version ${result.previousVersion} to ${result.version}.\n${outputLine}`;
  }
  const { separate } = options;
  if (separate !== undefined && separate !== "true" && separate !== "false")
    throw new Error("--separate must be true or false.");
  const result = await convertToWeb(input, output, {
    separate: separate !== "false",
    runtimeDir: options.runtime,
    ruffleDir: options.ruffle,
    resourcesDir: options.resources,
    encoding: options.encoding,
    runtimeCacheDir: options["cache-dir"],
    offline: Boolean(options.offline),
    chooseArchiveOrder: createArchiveOrderChooser(write),
    chooseRemoveArchives: createRemoveArchivesChooser(write),
    confirmChecksumMismatch: createChecksumMismatchChooser(write),
    chooseEncoding: choose,
    textEncoding: options["text-encoding"],
    textSource: options["text-source"],
    onPlan: (plan) =>
      write(
        `Archives (${plan.archiveSelection}): ${plan.archives.join(" -> ") || "loose files"}\n`,
      ),
    onRuntimeProgress: (event) => {
      if (event.type === "flash-upstream-check")
        write("Checking upstream Ruffle Flash runtime...\n");
      if (event.type === "flash-cache")
        write(`Using cached Ruffle ${event.version}: ${event.path}\n`);
      if (event.type === "flash-download")
        write(
          `Downloading Ruffle ${event.version} (Flash files remain lazy in the browser)...\n`,
        );
      if (event.type === "missing")
        write(
          `Runtime folder not found: ${event.path}. Resolving the default runtime.\n`,
        );
      if (event.type === "upstream-check")
        write("Checking upstream KiriKiri Z runtime...\n");
      if (event.type === "upstream-version")
        write(`Upstream runtime: ${event.id}\n`);
      if (event.type === "cache")
        write(`Using cached runtime: ${event.path}\n`);
      if (event.type === "download-start")
        write(
          `Downloading KiriKiri Z runtime (${(event.bytes / 1024 ** 2).toFixed(1)} MiB) to ${event.path}\n`,
        );
      if (event.type === "download-file")
        write(
          `Runtime file ${event.completed}/${event.total}: ${event.path}\n`,
        );
    },
    entry: options.entry,
    gameId: options["game-id"],
    archiveLookup: options["archive-lookup"],
    compatibility: options.compat,
    args: options.arg,
    maxBytes: limit(options["max-bytes"]),
  });
  const outputLine = `Output: ${result.output}`;
  if (separate === "false") {
    const loose = result.looseAssets;
    const disposition = result.archivesReplaced
      ? "archives moved into data/"
      : `XP3 archives kept: ${result.removalKeptReason}`;
    const detail = loose.allowed
      ? `${loose.detail}; ${disposition}`
      : `${loose.detail}; XP3 archives kept`;
    return `${outputLine}\nUnpacked assets: ${loose.allowed ? "allowed" : "not allowed"} (${detail})`;
  }
  return outputLine;
}
