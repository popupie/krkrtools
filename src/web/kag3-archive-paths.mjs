import { posix } from "node:path";

// On desktop, KAG registers archive-name/subdirectory/ and
// archive-name.xp3>subdirectory/. A web export merges the archive's inner
// tree into web://./, so it can provide the same subdirectory without a copy.
export function kagArchivePathSource(files) {
  const aliases = new Map();
  for (const { path, source } of files) {
    if (!/\.xp3$/iu.test(source) || source.startsWith("loose:")) continue;
    const directory = posix.dirname(path);
    if (directory === ".") continue;
    const archive = posix.basename(source).slice(0, -4).toLowerCase();
    const directoryKey = directory.toLowerCase();
    if (directoryKey === archive || directoryKey.startsWith(archive + "/"))
      continue;
    aliases.set(`${archive}/${directoryKey}/`, `web://./${directory}/`);
  }
  if (!aliases.size) return "";
  const mapping = [...aliases]
    .map(
      ([key, value]) => `  ${JSON.stringify(key)} => ${JSON.stringify(value)}`,
    )
    .join(",\n");
  return `// Register flattened folders where KAG expects archive-backed folders.
global.krkrtoolsArchivePaths = %[
${mapping}
];
global.krkrtoolsNativeAddAutoPath = Storages.addAutoPath;
Storages.addAutoPath = function(path) {
  var relative = (string path).replace(/\\\\/g, "/").replace(/^web:\\/\\/\\.\\//i, "").toLowerCase();
  var fallback = global.krkrtoolsArchivePaths[relative];
  if(fallback !== void) global.krkrtoolsNativeAddAutoPath(fallback);
  return global.krkrtoolsNativeAddAutoPath(...);
};
`;
}
