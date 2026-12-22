import { constants } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdtemp,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { basename, join } from "node:path";
import { inspectExecutable } from "../inspect/pe.mjs";
import { publishDirectory } from "../files.mjs";

export async function desktopAllowsLooseAssets(files) {
  const executables = files.filter((file) => /\.exe$/iu.test(file.path));
  let allowed = false;
  for (const file of executables) {
    let report;
    try {
      report = await inspectExecutable(file.full, { securityOnly: true });
    } catch {
      return false;
    }
    const security = report?.securityOptions;
    if (!security) continue;
    if (security.forcedataxp3 !== 0) return false;
    // data.xp3 and data/ are auto-discovered next to the executable.
    if (!file.path.includes("/")) allowed = true;
  }
  return allowed;
}

// Retire archives only after both the raw desktop data and the web export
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
        try {
          await link(target, original);
        } catch {
          await copyFile(target, original, constants.COPYFILE_EXCL);
        }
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

export async function isCombinedWebExport(folder) {
  try {
    if (!(await lstat(folder)).isDirectory()) return false;
    const manifest = join(folder, "browser-game.json");
    if (!(await lstat(manifest)).isFile()) return false;
    const metadata = JSON.parse(await readFile(manifest, "utf8"));
    return (
      metadata?.format === "krkrtools-web-export" &&
      metadata.layout === "combined"
    );
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return false;
    throw error;
  }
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
