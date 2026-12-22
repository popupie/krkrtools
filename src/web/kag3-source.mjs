import { readFile } from "node:fs/promises";

// Keep the exported compatibility script in one TJS compilation unit.
// Its setup, text capture and commands share global runtime functions.
export async function readKag3Source() {
  const parts = await Promise.all(
    ["kag3-setup.tjs", "kag3-text.tjs", "kag3-commands.tjs"].map((name) =>
      readFile(new URL(name, import.meta.url)),
    ),
  );
  return Buffer.concat(parts);
}
