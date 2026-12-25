import { createHash } from "node:crypto";
import { extname } from "node:path";

export const SHARED_DATA_ROOT = "../data/";
export const BROWSER_VARIANT_DIR = "_krkrtools-web";

export function browserVariantPath(path) {
  const key = createHash("sha256").update(path).digest("hex");
  return `${BROWSER_VARIANT_DIR}/${key}${extname(path)}`;
}

export function assetRevision(files) {
  return createHash("sha256")
    .update(JSON.stringify(files))
    .digest("hex")
    .slice(0, 24);
}
