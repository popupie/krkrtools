import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { assertUniquePaths, safeRelativePath } from "../files.mjs";

export function validateManifest(manifest) {
  if (
    manifest.format !== "krkrtools-runtime" ||
    manifest.version !== 1 ||
    !/^[a-zA-Z0-9_-]{1,96}$/u.test(manifest.id) ||
    !Array.isArray(manifest.files) ||
    !manifest.files.length ||
    manifest.files.length > 256
  )
    throw new Error("Invalid runtime download manifest.");
  let total = 0;
  for (const file of manifest.files) {
    if (
      safeRelativePath(file.path) !== file.path ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      file.bytes > 128 * 1024 ** 2 ||
      (!file.sha256 && !file.gitSha) ||
      (file.sha256 !== undefined && !/^[a-f0-9]{64}$/u.test(file.sha256)) ||
      (file.gitSha !== undefined && !/^[a-f0-9]{40}$/u.test(file.gitSha))
    )
      throw new Error("Invalid runtime file manifest.");
    const url = new URL(file.url);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error(
        "Runtime downloads require HTTPS without URL credentials.",
      );
    total += file.bytes;
  }
  if (total > 256 * 1024 ** 2)
    throw new Error("Runtime download exceeds 256 MiB.");
  assertUniquePaths(manifest.files);
}

export async function directoryBelow(root, relative) {
  let current = root;
  for (const part of relative.split("/").filter(Boolean)) {
    current = join(current, part);
    try {
      await mkdir(current);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
    if (!(await lstat(current)).isDirectory())
      throw new Error(
        `Cache path must be a directory without symlinks: ${current}`,
      );
  }
  return current;
}

export async function cachedFileMatches(root, file) {
  const path = join(root, file.path);
  try {
    // Check parents too. Hashing a path must never follow an unexpected symlink.
    let parent = root;
    for (const part of file.path.split("/").slice(0, -1)) {
      parent = join(parent, part);
      if (!(await lstat(parent)).isDirectory())
        throw new Error(`Invalid runtime cache directory: ${parent}`);
    }
    const details = await lstat(path);
    if (!details.isFile())
      throw new Error(
        `Invalid runtime cache file (symlinks are unsupported): ${path}`,
      );
    if (details.size !== file.bytes) return false;
    const hash = file.sha256 ? createHash("sha256") : null;
    const git = file.gitSha
      ? createHash("sha1").update(`blob ${file.bytes}\0`)
      : null;
    for await (const bytes of createReadStream(path)) {
      hash?.update(bytes);
      git?.update(bytes);
    }
    return (
      (!hash || hash.digest("hex") === file.sha256) &&
      (!git || git.digest("hex") === file.gitSha)
    );
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function downloadFile(root, file, fetchImpl) {
  const parent = file.path.includes("/")
    ? await directoryBelow(root, file.path.split("/").slice(0, -1).join("/"))
    : root;
  const temporary = await mkdtemp(join(parent, ".krkrtools-download-"));
  try {
    const response = await fetchImpl(file.url, {
      redirect: "error",
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    }
    const path = join(temporary, "download");
    const output = await open(path, "wx", 0o600);
    const hash = createHash("sha256");
    const git = file.gitSha
      ? createHash("sha1").update(`blob ${file.bytes}\0`)
      : null;
    let size = 0;
    try {
      for await (const chunk of response.body) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > file.bytes)
          throw new Error("Download exceeds its pinned size.");
        hash.update(bytes);
        git?.update(bytes);
        await output.writeFile(bytes);
      }
      const sha256 = hash.digest("hex");
      if (
        size !== file.bytes ||
        (file.sha256 && sha256 !== file.sha256) ||
        (git && git.digest("hex") !== file.gitSha)
      )
        throw new Error(
          "Download size/checksum does not match upstream runtime metadata.",
        );
      await output.sync();
    } finally {
      await output.close();
    }
    // Concurrent invocations may publish the same verified bytes. Each rename
    // publishes a complete file. Partial downloads never become runtime files.
    await rename(path, join(root, file.path));
  } catch (error) {
    throw new Error(
      `Could not download ${file.path}: ${error.message}. Retry, or supply --runtime <built folder>.`,
      { cause: error },
    );
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function writeJsonAtomically(root, name, value) {
  const temporary = await mkdtemp(join(root, ".krkrtools-download-"));
  try {
    await writeFile(
      join(temporary, "data.json"),
      `${JSON.stringify(value, null, 2)}\n`,
    );
    await rename(join(temporary, "data.json"), join(root, name));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
