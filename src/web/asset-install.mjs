import { mkdir, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { asciiLower, copyAndHash, hashFile, pathKey } from "../files.mjs";
import { extractXp3To } from "../archive/xp3.mjs";
import { IGNORED_EXTENSIONS } from "./project.mjs";

export function createAssetInstaller(payload, { beforeReplace } = {}) {
  const manifestEntries = new Map();
  const directories = new Set();
  const install = async (
    path,
    full,
    origin,
    { allowOverride = false, allowIdentical = false } = {},
  ) => {
    const physical = asciiLower(path);
    const key = pathKey(physical);
    const previous = manifestEntries.get(key);
    if (
      previous &&
      !allowOverride &&
      allowIdentical &&
      previous.path === physical
    ) {
      const { bytes, sha256 } = await hashFile(full);
      if (bytes === previous.bytes && sha256 === previous.sha256) return;
      throw new Error(
        `Conflicting base archive file: ${path} in ${previous.source} and ${origin}. Run web in a terminal and place the preferred archive later in the order.`,
      );
    }
    if (previous && (!allowOverride || previous.path !== physical))
      throw new Error(
        `Ambiguous loose/archive file collision: ${path}. Move overrides into an explicitly ordered patch archive.`,
      );
    // Check each parent once; avoid quadratic scans on large asset manifests.
    const parents = key.split("/");
    parents.pop();
    if (directories.has(key))
      throw new Error(`File/directory conflict: ${path}`);
    for (let i = 1; i <= parents.length; i++) {
      const parent = parents.slice(0, i).join("/");
      if (manifestEntries.has(parent))
        throw new Error(`File/directory conflict: ${path}`);
      directories.add(parent);
    }
    const target = join(payload, physical);
    if (previous) {
      await beforeReplace?.(previous, target);
      await rm(target, { force: true });
    }
    const hash = await copyAndHash(full, target);
    manifestEntries.set(key, { path: physical, source: origin, ...hash });
  };
  return { manifestEntries, install };
}

export async function installArchiveAssets({
  staging,
  project,
  maxBytes,
  onProgress,
  confirmChecksumMismatch,
  manifestEntries,
  install,
  nativePlugins,
}) {
  const { parsed, selection, plan, automaticLookup } = project;
  const { archiveLookup } = plan;
  const filenameMappings = [];
  const patchOverrides = [];
  const archiveFilters = [];
  const reviewedOrder = selection.mode === "interactive";
  for (let index = 0; index < parsed.length; index++) {
    const archive = parsed[index];
    const isPatch = selection.patches.includes(archive.source);
    const extracted = join(staging, `.archive-${index}`);
    await mkdir(extracted);
    const extraction = await extractXp3To(archive, extracted, {
      maxBytes,
      onProgress,
      confirmChecksumMismatch,
    });
    if (extraction.filters.length)
      archiveFilters.push({
        archive: archive.source,
        filters: extraction.filters,
      });
    const earlier = [...manifestEntries.values()];
    const earlierByName = new Map();
    if (archiveLookup === "basename" && isPatch)
      for (const item of earlier) {
        const key = pathKey(basename(item.path));
        if (!earlierByName.has(key)) earlierByName.set(key, []);
        earlierByName.get(key).push(item);
      }
    for (const [fileIndex, file] of archive.entries.entries()) {
      const physical = extraction.paths[fileIndex].extracted;
      if (IGNORED_EXTENSIONS.has(extname(file.path).toLowerCase())) {
        nativePlugins.push({
          path: file.path,
          source: archive.source,
          bytes: file.size,
        });
        continue;
      }
      if (physical !== file.path)
        filenameMappings.push({
          original: file.path,
          extracted: physical,
          source: archive.source,
        });
      if (archiveLookup === "basename" && isPatch && !file.path.includes("/")) {
        const matches = earlierByName.get(pathKey(file.path)) ?? [];
        // A previous flat patch leaves a root alias and the canonical path.
        // Identical bytes in those paths represent one unambiguous asset.
        if (
          automaticLookup &&
          new Set(matches.map((match) => match.sha256)).size > 1
        )
          throw new Error(
            `Flat patch ${archive.source}>${file.path} matches multiple earlier paths. Choose --archive-lookup path or basename explicitly.`,
          );
        for (const previous of matches) {
          if (pathKey(previous.path) === pathKey(file.path)) continue;
          await install(
            previous.path,
            join(extracted, physical),
            archive.source,
            { allowOverride: true },
          );
          patchOverrides.push({
            path: previous.path,
            patchPath: file.path,
            source: archive.source,
          });
        }
      }
      await install(physical, join(extracted, physical), archive.source, {
        allowOverride: index > 0 && (reviewedOrder || isPatch),
        allowIdentical: !reviewedOrder && !isPatch,
      });
    }
    await rm(extracted, { recursive: true });
  }
  return { filenameMappings, patchOverrides, archiveFilters };
}
