import { createInterface } from "node:readline";

export function createArchiveOrderChooser(write) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || !process.stderr.isTTY)
    return undefined;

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
      prompt: "Archive order > ",
    });
    try {
      showOrder("Suggested XP3 load order");
      write("Later archives win when file paths overlap.\n");
      write(
        "Press Enter to export, type two numbers to move an archive (e.g. moving archive number 5 to number 2: 5 2), r to reset, or q to cancel.\n",
      );
      prompt.prompt();

      for await (const line of prompt) {
        const answer = line.trim().toLowerCase();
        if (answer === "") return order;
        if (answer === "q" || answer === "quit") break;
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

      throw new Error("Archive order review canceled.");
    } finally {
      prompt.close();
    }
  };
}
