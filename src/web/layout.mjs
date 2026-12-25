import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdtemp,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { inspectExecutable } from "../inspect/pe.mjs";
import { publishDirectory } from "../files.mjs";

// Report whether the game's desktop executable permits a loose data/ folder.
// Returns { allowed, verified, detail }; `verified` is false when the
// executables cannot be read or carry no security record, in which case the
// setting cannot be confirmed either way.
export async function inspectLooseAssetAllowance(files) {
  const executables = files.filter((file) => /\.exe$/iu.test(file.path));
  if (!executables.length)
    return {
      allowed: false,
      verified: false,
      detail: "no executable found; loose-asset support cannot be verified",
    };
  let allowed = false;
  for (const file of executables) {
    let report;
    try {
      report = await inspectExecutable(file.full, { securityOnly: true });
    } catch {
      return {
        allowed: false,
        verified: false,
        detail: `could not read ${file.path}`,
      };
    }
    const security = report?.securityOptions;
    if (!security) continue;
    if (security.forcedataxp3 === null)
      return {
        allowed: false,
        verified: false,
        detail: `${file.path} carries an unreadable security record`,
      };
    if (security.forcedataxp3 !== 0)
      return {
        allowed: false,
        verified: true,
        detail: `${file.path} requires XP3 (forcedataxp3=${security.forcedataxp3})`,
      };
    // data.xp3 and data/ are auto-discovered next to the executable.
    if (!file.path.includes("/")) allowed = true;
  }
  if (allowed)
    return {
      allowed: true,
      verified: true,
      detail: "executable permits a loose data/ folder",
    };
  return {
    allowed: false,
    verified: false,
    detail: "no root-level executable permits a loose data/ folder",
  };
}

export async function desktopAllowsLooseAssets(files) {
  return (await inspectLooseAssetAllowance(files)).allowed;
}

// Retire archives only after both the shared data and the web export
// have been published. A reversible rename phase keeps a failed removal
// from leaving some archives missing and others in place.
export async function removeDesktopArchives(source, archives) {
  const unchanged = (before, after) =>
    after.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeMs === after.mtimeMs &&
    before.ctimeMs === after.ctimeMs;
  const backup = await mkdtemp(join(source, ".krkrtools-archives-"));
  const moved = [];
  try {
    for (const archive of archives) {
      if (!unchanged(archive.stat, await lstat(archive.full)))
        throw new Error(`Archive changed during export: ${archive.path}`);
      const target = join(backup, basename(archive.path));
      await rename(archive.full, target);
      moved.push({ original: archive.full, target });
    }
  } catch (error) {
    try {
      for (const { original, target } of moved.reverse()) {
        await copyFile(target, original, constants.COPYFILE_EXCL);
        await rm(target);
      }
      await rm(backup, { recursive: true, force: true });
    } catch (restoreError) {
      throw new Error(
        `Could not restore the original archives. Recover them from ${backup}: ${restoreError.message}`,
      );
    }
    throw error;
  }
  await rm(backup, { recursive: true });
}

export async function readCombinedWebExport(folder) {
  try {
    if (!(await lstat(folder)).isDirectory()) return null;
    const manifest = join(folder, "browser-game.json");
    if (!(await lstat(manifest)).isFile()) return null;
    const metadata = JSON.parse(await readFile(manifest, "utf8"));
    return metadata?.format === "krkrtools-web-export" &&
      metadata.layout === "combined"
      ? metadata
      : null;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function isCombinedWebExport(folder) {
  return Boolean(await readCombinedWebExport(folder));
}

export async function publishWebExport({ staging, output, project, assets }) {
  const { source, desktopArchiveCandidates } = project;
  const { desktopData } = assets;
  if (desktopData) {
    const desktopDir = join(source, "data");
    await publishDirectory(desktopData, desktopDir);
    try {
      await publishDirectory(staging, output);
    } catch (error) {
      await rm(desktopDir, { recursive: true, force: true });
      throw error;
    }
    await removeDesktopArchives(source, desktopArchiveCandidates);
  } else {
    await publishDirectory(staging, output);
  }
}
