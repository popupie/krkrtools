import { createHash } from "node:crypto";
import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import {
  assertUniquePaths,
  listFiles,
  pathKey,
  requireDirectory,
} from "../files.mjs";
import { readXp3 } from "../archive/xp3.mjs";
import { classifyGame } from "../inspect/classify.mjs";
import { reviewArchiveOrder, selectArchives } from "./archives.mjs";
import { desktopAllowsLooseAssets, isCombinedWebExport } from "./layout.mjs";

export const IGNORED_ROOTS = new Set([
  ".git",
  "node_modules",
  "savedata",
  "save",
]);
export const IGNORED_EXTENSIONS = new Set([
  ".exe",
  ".dll",
  ".tpm",
  ".xp3",
  ".sig",
  ".pdb",
]);

export async function planWebExport(
  sourceDir,
  outputPath,
  {
    separate,
    gameId,
    entry,
    args,
    archiveLookup,
    compatibility,
    maxBytes,
    chooseArchiveOrder,
  },
) {
  const automaticLookup = archiveLookup === "auto";
  const source = await requireDirectory(sourceDir);
  const combinedPath = join(source, "web");
  let destination =
    outputPath ?? join(dirname(source), `${basename(source)} web`);
  let combinedEntries = [];
  if (!separate) {
    destination = combinedPath;
    if (outputPath !== undefined) {
      const output = resolve(outputPath);
      const parent = await realpath(dirname(output)).catch((error) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      });
      if (parent !== source || basename(output) !== "web")
        throw new Error(
          `With --separate false, --out must be ${combinedPath}.`,
        );
    }
    combinedEntries = await readdir(source);
    if (combinedEntries.some((name) => name.toLowerCase() === "web"))
      throw new Error(`Game folder already contains web/: ${combinedPath}`);
  }
  const id =
    gameId ??
    createHash("sha256")
      .update(`${await realpath(source)}\0${entry}`)
      .digest("hex")
      .slice(0, 24);
  if (!/^[a-zA-Z0-9_-]{1,64}$/u.test(id))
    throw new Error(
      "--game-id must contain 1–64 ASCII letters, digits, hyphens or underscores.",
    );
  const saveStorage = `file://./persist/krkrtools/${id}`;
  const hasCombinedExport =
    separate && (await isCombinedWebExport(combinedPath));
  const allFiles = await listFiles(source, source, {
    skipRootEntry: (name) =>
      name.startsWith(".web.tmp-") ||
      (hasCombinedExport && name === "web") ||
      (!separate && name.toLowerCase() === "web"),
  });
  const archiveFiles = allFiles.filter((file) => /\.xp3$/iu.test(file.path));
  const selection =
    chooseArchiveOrder && archiveFiles.length > 1
      ? await reviewArchiveOrder(archiveFiles, chooseArchiveOrder)
      : selectArchives(archiveFiles);
  // A combined export can always retain the existing desktop archives.
  // Replace them only when the desktop executable allows a loose data/
  // project and the entire original archive set can be represented there.
  // The order chosen in the prompt can differ from the desktop game's.
  const canReplaceArchiveSet =
    !separate &&
    selection.mode === "automatic" &&
    selection.files.some((file) => pathKey(file.path) === "data.xp3") &&
    selection.files.every((file) => !file.path.includes("/")) &&
    !combinedEntries.some((name) => name.toLowerCase() === "data") &&
    !selection.files.some((archive) =>
      allFiles.some(
        (file) => pathKey(file.path) === pathKey(`${archive.path}.sig`),
      ),
    );
  const desktopCanUseLooseFiles =
    canReplaceArchiveSet &&
    (await desktopAllowsLooseAssets(
      allFiles.filter(
        (file) => !IGNORED_ROOTS.has(file.path.split("/")[0].toLowerCase()),
      ),
    ));
  const desktopArchiveCandidates = desktopCanUseLooseFiles
    ? await Promise.all(
        selection.files.map(async (file) => ({
          ...file,
          stat: await lstat(file.full),
        })),
      )
    : [];
  const parsed = [];
  let expandedBytes = 0;
  for (const file of selection.files) {
    const archive = await readXp3(file.full);
    expandedBytes += archive.bytes;
    parsed.push({ ...archive, source: file.path });
  }
  const framework =
    compatibility === "auto" || automaticLookup
      ? (
          await classifyGame({
            files: allFiles,
            archives: parsed,
            executableFiles: [],
          })
        ).framework
      : null;
  if (compatibility === "auto")
    compatibility = framework.id === "kag3" ? "kag3" : "none";
  if (automaticLookup)
    archiveLookup = framework.id === "kag3" ? "basename" : "path";
  const launchArgs = [...args];
  if (compatibility === "kag3") {
    // KAG3 uses the 2D window API. Keep SDL for WebKit compatibility, but
    // retain one rendering worker: drawthread=0 stalls this Web runtime.
    if (!args.some((arg) => /^-drawdevice(?:=|$)/iu.test(arg)))
      launchArgs.push("-drawdevice=sdl");
    if (!args.some((arg) => /^-drawthread(?:=|$)/iu.test(arg)))
      launchArgs.push("-drawthread=1");
  }
  const plan = {
    archives: parsed.map((archive) => archive.source),
    archiveSelection: selection.mode,
    compatibility,
    archiveLookup,
    framework,
  };
  const loose = allFiles.filter(
    (file) =>
      !IGNORED_ROOTS.has(file.path.split("/")[0].toLowerCase()) &&
      !IGNORED_EXTENSIONS.has(extname(file.path).toLowerCase()),
  );
  expandedBytes += loose.reduce((sum, file) => sum + file.size, 0);
  if (!Number.isSafeInteger(expandedBytes) || expandedBytes > maxBytes)
    throw new Error("Expanded export exceeds the extraction limit.");
  assertUniquePaths(loose);
  return {
    source,
    destination,
    id,
    saveStorage,
    allFiles,
    selection,
    parsed,
    plan,
    loose,
    expandedBytes,
    launchArgs,
    desktopArchiveCandidates,
    automaticLookup,
  };
}
