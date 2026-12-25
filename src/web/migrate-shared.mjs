import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  copyAndHash,
  exists,
  hashFile,
  listFiles,
  publishDirectory,
  safeRelativePath,
} from "../files.mjs";
import { generatedLauncherSource, scriptJson } from "./launcher.mjs";
import { patchLooseAssetUrlFetch } from "./runtime.mjs";
import {
  assetRevision,
  browserVariantPath,
  BROWSER_VARIANT_DIR,
  SHARED_DATA_ROOT,
} from "./shared-data.mjs";

export async function upgradeSharedData(
  webDir,
  metadata,
  manifest,
  replaceFile,
) {
  const root = manifest.root;
  if (
    basename(webDir) !== "web" ||
    metadata.layout !== "combined" ||
    typeof root !== "string" ||
    !/^gamedata\/[a-f0-9]{24}\/$/u.test(root) ||
    metadata.data?.root !== root
  )
    return false;

  const data = join(dirname(webDir), "data");
  if (!(await exists(data))) return false;
  if (!(await lstat(data)).isDirectory())
    throw new Error("The desktop data/ folder must be a regular directory.");
  if (!(await exists(join(data, "startup.tjs")))) return false;
  if ((await readdir(dirname(webDir))).some((name) => /\.xp3$/iu.test(name)))
    return false;
  const gameFiles = await listFiles(data);
  const variantDir = join(data, BROWSER_VARIANT_DIR);
  const runtimeList = join(data, "krkrz_files.json");
  for (const path of [variantDir, runtimeList]) {
    if (await exists(path))
      throw new Error(`Shared asset path already exists: ${path}`);
  }

  const legacy = join(webDir, root.replace(/\/$/u, ""));
  if ((await realpath(legacy)) !== legacy)
    throw new Error("Invalid legacy game asset directory.");
  const remaining = new Set((await listFiles(legacy)).map((file) => file.path));
  if (!remaining.delete("krkrz_files.json"))
    throw new Error("The legacy browser asset list is missing.");
  const nativePaths = new Map(gameFiles.map((file) => [file.path, file]));
  for (const entry of manifest.files) {
    if (
      typeof entry?.path !== "string" ||
      safeRelativePath(entry.path) !== entry.path ||
      entry.browserPath !== undefined ||
      !remaining.delete(entry.path)
    )
      throw new Error(`Invalid legacy game asset: ${entry?.path}`);
  }
  if (remaining.size)
    throw new Error(
      `The legacy game asset directory contains unlisted files: ${[...remaining].slice(0, 5).join(", ")}`,
    );

  const originals = new Map();
  for (const name of [
    "krkrz.js",
    "webconfig.js",
    "lib/launch.mjs",
    "asset_manifest.json",
    "browser-game.json",
  ]) {
    const path = join(webDir, name);
    if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
      throw new Error(`Invalid export file: ${name}`);
    originals.set(path, await readFile(path));
  }
  const enginePath = join(webDir, "krkrz.js");
  const engine = patchLooseAssetUrlFetch(
    originals.get(enginePath).toString("utf8"),
    true,
  );
  const configPath = join(webDir, "webconfig.js");
  const assignment = `var KRKRZ_WEB_DEFAULT_WEBBASE = ${scriptJson(root)};`;
  const previousConfig = originals.get(configPath).toString("utf8");
  if (!previousConfig.includes(assignment))
    throw new Error(
      "The configured browser asset path differs from the manifest.",
    );
  const config = previousConfig.replace(
    assignment,
    `var KRKRZ_WEB_DEFAULT_WEBBASE = ${scriptJson(SHARED_DATA_ROOT)};`,
  );
  const nextMetadata = structuredClone(metadata);
  const runtime = nextMetadata.runtime;
  const runtimeFile = runtime?.files?.find((file) => file.path === "krkrz.js");
  if (!runtimeFile || !metadata.projectId)
    throw new Error("The legacy export is missing its runtime metadata.");
  runtimeFile.bytes = Buffer.byteLength(engine);
  runtimeFile.sha256 = createHash("sha256").update(engine).digest("hex");
  runtime.buildHash = createHash("sha256")
    .update(JSON.stringify(runtime.files))
    .digest("hex");
  nextMetadata.data.root = SHARED_DATA_ROOT;

  const stage = await mkdtemp(join(webDir, ".shared-data-"));
  const variants = join(stage, "variants");
  const written = [];
  let publishedVariants = false;
  let publishedList = false;
  let committed = false;
  try {
    await mkdir(variants);
    const files = [];
    for (const entry of manifest.files) {
      const browser = join(legacy, entry.path);
      const hash = await hashFile(browser);
      const native = nativePaths.get(entry.path);
      const next = { ...entry, ...hash };
      if (
        !(
          native?.size === hash.bytes &&
          (await hashFile(native.full)).sha256 === hash.sha256
        )
      ) {
        next.browserPath = browserVariantPath(entry.path);
        Object.assign(
          next,
          await copyAndHash(
            browser,
            join(variants, basename(next.browserPath)),
          ),
        );
      }
      files.push(next);
    }
    const nextManifest = {
      ...manifest,
      root: SHARED_DATA_ROOT,
      files,
      revision: assetRevision(files),
      bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    };
    const launcher = generatedLauncherSource(
      metadata.projectId,
      runtime.buildHash,
      Boolean(runtime.jspi),
      runtime.args ?? [],
      metadata.conversion?.compatibility,
      metadata.conversion?.plugins?.flash ? SHARED_DATA_ROOT : null,
      nextManifest.revision,
      true,
    );
    await publishDirectory(variants, variantDir);
    publishedVariants = true;
    await writeFile(
      runtimeList,
      `${JSON.stringify(files.map((file) => file.path))}\n`,
      { flag: "wx" },
    );
    publishedList = true;
    for (const [path, content] of [
      [enginePath, engine],
      [configPath, config],
      [join(webDir, "lib/launch.mjs"), launcher],
      [
        join(webDir, "asset_manifest.json"),
        `${JSON.stringify(nextManifest, null, 2)}\n`,
      ],
      [
        join(webDir, "browser-game.json"),
        `${JSON.stringify(nextMetadata, null, 2)}\n`,
      ],
    ]) {
      await replaceFile(path, Buffer.from(content));
      written.push(path);
    }
    await rename(legacy, join(stage, "legacy"));
    committed = true;
    Object.assign(manifest, nextManifest);
    Object.assign(metadata, nextMetadata);
    return true;
  } catch (error) {
    for (const path of written.reverse())
      await replaceFile(path, originals.get(path));
    if (publishedList) await rm(runtimeList, { force: true });
    if (publishedVariants)
      await rm(variantDir, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(stage, { recursive: true, force: true });
    if (committed) {
      await rmdir(dirname(legacy)).catch((error) => {
        if (!["ENOTEMPTY", "ENOENT"].includes(error.code)) throw error;
      });
    }
  }
}
