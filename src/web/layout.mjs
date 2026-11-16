import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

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
