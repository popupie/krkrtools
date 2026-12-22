import { rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  assertUniquePaths,
  listFiles,
  newStaging,
  publishFile,
  requireDirectory,
} from "./files.mjs";
import { MAX_FILES, writeXp3 } from "./archive/xp3.mjs";
import { resolvePackMode } from "./constants.mjs";
import { restoreArchivePaths } from "./archive/paths.mjs";

export async function packXp3(sourceDir, outputPath, options = {}) {
  const source = await requireDirectory(sourceDir);
  const files = await restoreArchivePaths(source, await listFiles(source));
  assertUniquePaths(files);
  if (!files.length) throw new Error("The source folder has no files.");
  if (files.length > MAX_FILES)
    throw new Error("Too many files for one XP3 archive.");
  const mode =
    options.mode !== undefined
      ? resolvePackMode(options.mode)
      : options.compress === false
        ? resolvePackMode("stored")
        : resolvePackMode("standard");
  const compress =
    options.compress !== undefined ? options.compress : mode.compress;
  const { output, staging } = await newStaging(
    outputPath ?? join(dirname(source), `${basename(source)}.xp3`),
    source,
  );
  try {
    const temporary = join(staging, "archive.xp3");
    await writeXp3(files, temporary, {
      compress,
      level: options.level ?? mode.level,
    });
    await publishFile(temporary, output);
    return {
      output,
      files: files.length,
      bytes: files.reduce((sum, file) => sum + file.size, 0),
      mode: { name: options.mode ?? mode.name, label: mode.label },
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
