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
import {
  inspectLooseAssetAllowance,
  readCombinedWebExport,
} from "./layout.mjs";
import { BROWSER_VARIANT_DIR, SHARED_DATA_ROOT } from "./shared-data.mjs";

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
    chooseRemoveArchives,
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
  const combinedExport = separate
    ? await readCombinedWebExport(combinedPath)
    : null;
  const sharedData = combinedExport?.data?.root === SHARED_DATA_ROOT;
  const allFiles = (
    await listFiles(source, source, {
      skipRootEntry: (name) =>
        name.startsWith(".web.tmp-") ||
        (combinedExport && name === "web") ||
        (!separate && name.toLowerCase() === "web"),
    })
  ).filter(
    ({ path }) =>
      !sharedData ||
      (path !== "data/krkrz_files.json" &&
        !path.startsWith(`data/${BROWSER_VARIANT_DIR}/`)),
  );
  const archiveFiles = allFiles.filter((file) => /\.xp3$/iu.test(file.path));
  // The deterministic order, used to tell whether the user kept it.
  let automaticOrder = null;
  try {
    automaticOrder = selectArchives(archiveFiles).files.map(
      (file) => file.path,
    );
  } catch {
    automaticOrder = null;
  }
  const interactive = typeof chooseArchiveOrder === "function";
  let selection;
  let orderUnchanged = true;
  if (interactive) {
    // Every interactive export asks for confirmation on the extraction.
    // The user may re-order the archives; any change marks the selection
    // as interactive and disqualifies archive replacement.
    const reviewed = await reviewArchiveOrder(
      archiveFiles,
      chooseArchiveOrder,
      automaticOrder ?? undefined,
    );
    orderUnchanged =
      automaticOrder !== null &&
      reviewed.files.length === automaticOrder.length &&
      reviewed.files.every(
        (file, index) => pathKey(file.path) === pathKey(automaticOrder[index]),
      );
    selection = {
      files: reviewed.files,
      patches: reviewed.patches,
      mode: orderUnchanged ? "automatic" : "interactive",
    };
  } else {
    selection = selectArchives(archiveFiles);
  }
  const looseAssets = await inspectLooseAssetAllowance(
    allFiles.filter(
      (file) => !IGNORED_ROOTS.has(file.path.split("/")[0].toLowerCase()),
    ),
  );
  // A combined export can always retain the existing desktop archives.
  // They are replaced by a loose data/ folder only when the desktop
  // executable allows unpacked assets, the whole original archive set can
  // be laid out in data/, the order stayed the automatic one, and the
  // user explicitly agreed to the removal.
  const sigArchive = selection.files.find((archive) =>
    allFiles.some(
      (file) => pathKey(file.path) === pathKey(`${archive.path}.sig`),
    ),
  );
  let removeArchives = false;
  let removalKeptReason;
  if (separate) {
    removalKeptReason = "standalone export";
  } else if (selection.files.length === 0) {
    removalKeptReason = "no archives in the game";
  } else if (!orderUnchanged) {
    removalKeptReason =
      "the reviewed order differs from the automatic selection";
  } else if (!looseAssets.allowed) {
    removalKeptReason = looseAssets.detail;
  } else if (
    !selection.files.some((file) => pathKey(file.path) === "data.xp3")
  ) {
    removalKeptReason = "no root data.xp3 in the game";
  } else if (selection.files.some((file) => file.path.includes("/"))) {
    removalKeptReason = "archives nested below the game folder root";
  } else if (combinedEntries.some((name) => name.toLowerCase() === "data")) {
    removalKeptReason = "a data/ folder already exists";
  } else if (sigArchive) {
    removalKeptReason = `${sigArchive.path}.sig sibling`;
  } else if (typeof chooseRemoveArchives !== "function") {
    removalKeptReason = "non-interactive runs keep the archives";
  } else {
    removeArchives = await chooseRemoveArchives({
      archives: selection.files.map((file) => file.path),
    });
    if (!removeArchives) removalKeptReason = "the user kept the archives";
  }
  const desktopArchiveCandidates = removeArchives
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
    looseAssets,
    removalKeptReason,
    automaticLookup,
  };
}
