import { basename } from "node:path";
import { assertUniquePaths, pathKey } from "../files.mjs";

function ambiguous(files, reason) {
  return new Error(
    `Cannot determine the XP3 archive order: ${reason}. ` +
      `Run web in a terminal to review the order. Found: ${files.map((file) => file.path).join(", ")}`,
  );
}

function comparePaths(a, b) {
  const left = pathKey(a.path);
  const right = pathKey(b.path);
  return left < right ? -1 : left > right ? 1 : 0;
}

function comparePatchNumbers(a, b) {
  if (a.number < b.number) return -1;
  if (a.number > b.number) return 1;
  return comparePaths(a.file, b.file);
}

function sortArchives(files, allowAmbiguous = false) {
  assertUniquePaths(files);
  if (files.length <= 1 && !allowAmbiguous) return { files, patches: [] };
  const base = files.find((file) => pathKey(file.path) === "data.xp3");
  if (!base && !allowAmbiguous)
    throw ambiguous(files, "multiple archives without a root data.xp3");
  const assets = [];
  const specialPatches = [];
  const appendPatches = [];
  const patches = [];
  const otherPatches = [];
  for (const file of files) {
    if (file === base) continue;
    if (file.path.includes("/") && !allowAmbiguous)
      throw ambiguous(files, `nested archive ${file.path}`);
    const name = pathKey(basename(file.path));
    if (!name.startsWith("patch")) {
      assets.push(file);
      continue;
    }
    if (name === "patch_sp.xp3") {
      specialPatches.push(file);
      continue;
    }
    const appendMatch = /^patch_append(\d+)\.xp3$/u.exec(name);
    if (appendMatch) {
      const number = BigInt(appendMatch[1]);
      if (
        !allowAmbiguous &&
        (number < 1n || number.toString() !== appendMatch[1])
      )
        throw ambiguous(
          files,
          `nonstandard patch append number in ${file.path}`,
        );
      appendPatches.push({ file, number });
      continue;
    }
    const match = /^patch(?:(\d+)|_(\d+))?\.xp3$/u.exec(name);
    if (!match) {
      if (!allowAmbiguous)
        throw ambiguous(files, `nonstandard patch archive ${file.path}`);
      otherPatches.push(file);
      continue;
    }
    const digits = match[1] ?? match[2] ?? "1";
    const number = BigInt(digits);
    const style = match[2] === undefined ? "classic" : "underscore";
    if (
      !allowAmbiguous &&
      (number.toString() !== digits ||
        (style === "classic" && match[1] !== undefined && number < 2n))
    )
      throw ambiguous(files, `nonstandard patch number in ${file.path}`);
    patches.push({ file, number, style });
  }
  assets.sort(comparePaths);
  specialPatches.sort(comparePaths);
  appendPatches.sort(comparePatchNumbers);
  patches.sort(comparePatchNumbers);
  otherPatches.sort(comparePaths);
  if (!allowAmbiguous) {
    if (new Set(patches.map((patch) => patch.style)).size > 1)
      throw ambiguous(
        files,
        "mixed patch.xp3 and patch_0.xp3 naming conventions",
      );
    let expected =
      patches[0]?.style === "underscore"
        ? 0n
        : patches[0]?.number === 1n
          ? 1n
          : 2n;
    for (const patch of patches) {
      if (patch.number !== expected++)
        throw ambiguous(files, "a gap in the numbered patch sequence");
    }
    let expectedAppend = 1n;
    for (const patch of appendPatches) {
      if (patch.number !== expectedAppend++)
        throw ambiguous(files, "a gap in the numbered patch append sequence");
    }
  }
  const orderedPatches = [
    ...specialPatches,
    ...appendPatches.map((patch) => patch.file),
    ...patches.map((patch) => patch.file),
    ...otherPatches,
  ];
  return {
    files: [...(base ? [base] : []), ...assets, ...orderedPatches],
    patches: orderedPatches.map((file) => file.path),
  };
}

export function selectArchives(files) {
  return { ...sortArchives(files), mode: "automatic" };
}

// Ask the user to confirm (and optionally re-order) the extracted archives.
// suggestedPaths, when given, is the strict automatic order; the user is
// shown it and any change marks the selection as interactive.
export async function reviewArchiveOrder(files, chooseOrder, suggestedPaths) {
  const suggestedArchives = sortArchives(files, true);
  const suggested =
    suggestedPaths ?? suggestedArchives.files.map((file) => file.path);
  const byPath = new Map(
    suggestedArchives.files.map((file) => [file.path, file]),
  );
  const order = await chooseOrder([...suggested], suggestedArchives.patches);
  if (!Array.isArray(order))
    throw new Error(
      "The reviewed order must include each archive exactly once.",
    );
  const selected = order.map((path) => byPath.get(path));
  if (
    selected.length !== files.length ||
    selected.includes(undefined) ||
    new Set(selected).size !== files.length
  )
    throw new Error(
      "The reviewed order must include each archive exactly once.",
    );
  return {
    files: selected,
    patches: suggestedArchives.patches,
    suggested: [...suggested],
  };
}
