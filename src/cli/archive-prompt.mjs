import { createInterface } from "node:readline";
import { basename } from "node:path";

const isInteractive = () =>
  process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY;

export function createChecksumMismatchChooser(write) {
  if (!isInteractive()) return undefined;

  return async ({ archive, path }) => {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
      prompt: "Keep this file and continue? [y/N] ",
    });
    prompt.once("SIGINT", () => prompt.close());
    try {
      write(
        `Adler-32 mismatch for ${JSON.stringify(path)} in ${JSON.stringify(basename(archive))}.\n`,
      );
      prompt.prompt();
      for await (const line of prompt) {
        const answer = line.trim().toLowerCase();
        if (answer === "y" || answer === "yes") return true;
        if (answer === "" || answer === "n" || answer === "no") return false;
        prompt.prompt();
      }
      return false;
    } finally {
      prompt.close();
    }
  };
}

// Show the extraction plan and ask for confirmation before anything is
// extracted. With more than one archive, the user can also re-order them;
// otherwise a single Enter confirms the plan.
export function createArchiveOrderChooser(write) {
  if (!isInteractive()) return undefined;

  return async (suggested, patches) => {
    let order = [...suggested];
    const patchPaths = new Set(patches);
    const showOrder = (title) => {
      const lines = order.map(
        (path, index) =>
          `${index + 1}. ${path}${patchPaths.has(path) ? " (patch)" : ""}`,
      );
      write(`\n${title}\n${lines.join("\n")}\n`);
    };

    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
      prompt: "Extraction > ",
    });
    try {
      if (order.length === 0) {
        write("\nNo archives found — loose files only.\n");
      } else {
        showOrder(
          order.length > 1 ? "Suggested XP3 load order" : "Extraction plan",
        );
      }
      if (order.length > 1) {
        write("Later archives win when file paths overlap.\n");
        write(
          "Press Enter to export, type two numbers to move an archive (e.g. moving archive number 5 to number 2: 5 2), r to reset, or q to cancel.\n",
        );
      } else {
        write("Press Enter to export, or q to cancel.\n");
      }
      prompt.prompt();

      for await (const line of prompt) {
        const answer = line.trim().toLowerCase();
        if (answer === "") return order;
        if (answer === "q" || answer === "quit") break;
        if (order.length <= 1) {
          write("Press Enter to export, or q to cancel.\n");
          prompt.prompt();
          continue;
        }
        if (answer === "r" || answer === "reset") {
          order = [...suggested];
          showOrder("Suggested XP3 load order");
        } else {
          const move = /^(?:move\s+)?([1-9]\d*)\s+([1-9]\d*)$/u.exec(answer);
          const from = Number(move?.[1]);
          const to = Number(move?.[2]);
          if (move && from <= order.length && to <= order.length) {
            const [archive] = order.splice(from - 1, 1);
            order.splice(to - 1, 0, archive);
            showOrder("Updated XP3 load order");
          } else {
            write(
              `Enter two positions from 1 to ${order.length}, or press Enter to export.\n`,
            );
          }
        }
        prompt.prompt();
      }

      throw new Error("Extraction review canceled.");
    } finally {
      prompt.close();
    }
  };
}

// Ask whether the desktop XP3 archives may be replaced by a loose data/
// folder. Only offered when the game allows unpacked assets and the order
// was left unchanged; the answer defaults to "no".
export function createRemoveArchivesChooser(write) {
  if (!isInteractive()) return undefined;

  return async ({ archives }) => {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
      prompt: "Remove XP3 archives and replace with loose data/? [y/N] ",
    });
    try {
      write(
        `The desktop game can read a loose data/ folder. Removing the archives:\n${archives.map((archive) => `  - ${archive}`).join("\n")}\n`,
      );
      write(
        "The archives are deleted after both versions have been published. Default: keep.\n",
      );
      prompt.prompt();
      for await (const line of prompt) {
        const answer = line.trim().toLowerCase();
        if (answer === "y" || answer === "yes") return true;
        if (answer === "" || answer === "n" || answer === "no") return false;
        write("Answer y to remove the archives, or Enter to keep them.\n");
        prompt.prompt();
      }
      return false;
    } finally {
      prompt.close();
    }
  };
}
