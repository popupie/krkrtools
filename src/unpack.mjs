import { lstat, readdir, rm } from "node:fs/promises";
import { basename, dirname, join, parse, resolve } from "node:path";
import {
  assertUniquePaths,
  listFiles,
  newStaging,
  publishDirectory,
  safeRelativePath,
} from "./files.mjs";
import { DEFAULT_MAX_BYTES, extractXp3To, readXp3 } from "./archive/xp3.mjs";
import { inspectPath } from "./inspect.mjs";
import {
  convertTextFiles,
  textConversionReport,
  writeTextEncodingReport,
} from "./text-encoding.mjs";

async function collectTxtFiles(root) {
  const files = [];
  for (const file of await listFiles(root)) {
    if (/\.txt$/iu.test(file.path)) files.push(file.full);
  }
  return files;
}

async function convertOutputText(output, options, chooseEncoding, write) {
  if (options.textEncoding !== undefined || options.textSource !== undefined) {
    const textEncoding = options.textEncoding ?? "auto";
    const textSource = options.textSource ?? "auto";
    const files = await collectTxtFiles(output);
    if (!files.length) return undefined;
    const result = await convertTextFiles(
      files,
      { textEncoding, textSource },
      { chooseEncoding, write },
    );
    const report = textConversionReport(result);
    const reportName =
      result.converted || result.skipped
        ? "text-encoding-report.json"
        : undefined;
    if (reportName)
      await writeTextEncodingReport(report, { outputDir: output });
    return { ...result, report: reportName };
  }
  return undefined;
}

export async function unpackXp3(archivePath, outputPath, options = {}) {
  const archive = await readXp3(archivePath);
  const { dir, name } = parse(archive.path);
  const { output, staging } = await newStaging(
    outputPath ?? join(dir, `${name} extracted`),
  );
  try {
    const result = await extractXp3To(archive, staging, options);
    await publishDirectory(staging, output);
    const textConversion = await convertOutputText(
      output,
      options,
      options.chooseEncoding,
      options.write,
    );
    return {
      output,
      files: archive.files,
      bytes: archive.bytes,
      renamedFiles: result.renamedFiles,
      ...(textConversion ? { textConversion } : {}),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function unpackPath(input, outputPath, options = {}) {
  const source = resolve(input);
  if ((await lstat(source)).isFile())
    return unpackXp3(source, outputPath, options);
  const report = await inspectPath(source, { classify: false });
  if (!report.archives.length) throw new Error("No XP3 archives were found.");
  const bytes = report.archives.reduce(
    (sum, archive) => sum + archive.bytes,
    0,
  );
  if (bytes > (options.maxBytes ?? DEFAULT_MAX_BYTES))
    throw new Error("Expanded archives exceed the extraction limit.");
  const targets = report.archives.map((archive) => ({
    path: safeRelativePath(archive.source.slice(0, -4)),
    archive,
  }));
  assertUniquePaths(targets);
  const { output, staging } = await newStaging(
    outputPath ??
      join(dirname(report.path), `${basename(report.path)} extracted`),
    report.path,
  );
  let files = 0;
  let renamedFiles = 0;
  try {
    for (const target of targets) {
      const result = await extractXp3To(
        target.archive,
        join(staging, target.path),
        options,
      );
      files += result.files;
      renamedFiles += result.renamedFiles;
    }
    await publishDirectory(staging, output);
    const textConversion = await convertOutputText(
      output,
      options,
      options.chooseEncoding,
      options.write,
    );
    return {
      output,
      files,
      bytes,
      archives: targets.length,
      renamedFiles,
      ...(textConversion ? { textConversion } : {}),
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
