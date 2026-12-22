import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isInside, requireDirectory } from "../files.mjs";
import DEFAULT_RUNTIME from "./manifest.json" with { type: "json" };
import { checkUpstreamRuntime } from "./upstream.mjs";
import {
  validateManifest,
  directoryBelow,
  cachedFileMatches,
  downloadFile,
  writeJsonAtomically,
} from "./cache-files.mjs";

export { DEFAULT_RUNTIME };

export function defaultRuntimeCacheDir({
  env = process.env,
  home = homedir(),
} = {}) {
  return join(
    env.XDG_CACHE_HOME && isAbsolute(env.XDG_CACHE_HOME)
      ? env.XDG_CACHE_HOME
      : join(home, ".cache"),
    "krkrtools",
  );
}

async function cachedSelection(base) {
  const path = join(base, ".runtime-latest.json");
  try {
    const details = await lstat(path);
    if (!details.isFile() || details.size > 256 * 1024)
      throw new Error("Invalid cached runtime selection.");
    const manifest = JSON.parse(await readFile(path, "utf8"));
    validateManifest(manifest);
    return manifest;
  } catch (error) {
    if (error.code === "ENOENT") return DEFAULT_RUNTIME;
    throw new Error(
      `Cannot read the last cached runtime: ${error.message}. Run online to check upstream again.`,
      { cause: error },
    );
  }
}

export async function resolveRuntime({
  runtimeDir,
  cacheDir = defaultRuntimeCacheDir(),
  offline = false,
  excludeRoot,
  onProgress,
  manifest: fixedManifest,
  fetchImpl = globalThis.fetch,
  checkUpstream = checkUpstreamRuntime,
} = {}) {
  if (runtimeDir) {
    try {
      return {
        path: await requireDirectory(runtimeDir),
        source: { type: "local" },
        downloaded: 0,
      };
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      onProgress?.({ type: "missing", path: resolve(runtimeDir) });
    }
  }
  if (fixedManifest) validateManifest(fixedManifest);
  const base = resolve(cacheDir);
  if (excludeRoot) {
    let ancestor = base;
    const missing = [];
    while (true) {
      try {
        const canonical = join(await realpath(ancestor), ...missing);
        if (isInside(excludeRoot, canonical))
          throw new Error(
            "Runtime cache must be outside the game folder. Choose another --cache-dir.",
          );
        break;
      } catch (error) {
        if (error.code !== "ENOENT" || dirname(ancestor) === ancestor)
          throw error;
        missing.unshift(basename(ancestor));
        ancestor = dirname(ancestor);
      }
    }
  }
  let manifest = fixedManifest;
  if (!manifest) {
    if (offline) manifest = await cachedSelection(base);
    else {
      onProgress?.({ type: "upstream-check" });
      manifest = await checkUpstream({ fetchImpl });
      onProgress?.({
        type: "upstream-version",
        id: manifest.id,
        revision: manifest.revision,
      });
    }
  }
  validateManifest(manifest);
  await mkdir(base, { recursive: true });
  const root = await directoryBelow(
    await requireDirectory(base),
    `runtimes/${manifest.id}`,
  );
  const missing = [];
  for (const file of manifest.files)
    if (!(await cachedFileMatches(root, file))) missing.push(file);
  if (missing.length && offline)
    throw new Error(
      `Runtime is not fully cached at ${root}. Run without --offline to download it, or supply --runtime <built folder>.`,
    );
  if (missing.length) {
    onProgress?.({
      type: "download-start",
      path: root,
      files: missing.length,
      bytes: missing.reduce((sum, file) => sum + file.bytes, 0),
    });
    let next = 0,
      completed = 0;
    const workers = await Promise.allSettled(
      Array.from({ length: Math.min(3, missing.length) }, async () => {
        while (next < missing.length) {
          const file = missing[next++];
          await downloadFile(root, file, fetchImpl);
          onProgress?.({
            type: "download-file",
            path: file.path,
            completed: ++completed,
            total: missing.length,
          });
        }
      }),
    );
    const failure = workers.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
    await writeJsonAtomically(root, ".runtime-source.json", manifest);
  } else onProgress?.({ type: "cache", path: root });
  // Update only after every file is verified. Failed newer downloads leave the
  // last complete selection available for an explicit --offline invocation.
  if (!fixedManifest && !offline)
    await writeJsonAtomically(
      await requireDirectory(base),
      ".runtime-latest.json",
      manifest,
    );
  return {
    path: root,
    source: {
      type: "download",
      id: manifest.id,
      repository: manifest.repository,
      revision: manifest.revision,
    },
    downloaded: missing.length,
    reused: manifest.files.length - missing.length,
    files: manifest.files.map((file) => file.path),
  };
}
