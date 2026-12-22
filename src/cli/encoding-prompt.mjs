import { createInterface } from "node:readline/promises";
import {
  createBatchEncodingChooser,
  formatEncodingChoice,
} from "../text-encoding.mjs";

export function textConversionSummary(conversion) {
  return conversion
    ? `\nConverted ${conversion.converted} text files ${conversion.encoding === "auto" ? "using source detection" : `to ${conversion.encoding}`}. Skipped ${conversion.skipped} files.` +
        (conversion.report ? `\nEncoding report: ${conversion.report}` : "")
    : "";
}

async function askEncodingChoice(choice, write) {
  write(
    `\n${formatEncodingChoice(choice)}` +
      "1. Use UTF-8 version\n2. Use CP932 version\n3. Do nothing (default)\n" +
      "4. Use UTF-8 version (apply to remaining files)\n5. Use CP932 version (apply to remaining files)\n6. Do nothing (apply to remaining files)\n",
  );
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    write("Do nothing selected for this noninteractive run.\n");
    return { encoding: "preserve" };
  }
  const prompt = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const closed = new Promise((resolve) =>
    prompt.once("close", () => resolve("")),
  );
  try {
    while (true) {
      const answer = (
        await Promise.race([prompt.question("Select [1/2/3/4/5/6] "), closed])
      ).trim();
      if (answer === "") return { encoding: "preserve" };
      if (/^[1-6]$/u.test(answer)) {
        const selection = Number(answer);
        const encoding = ["utf8", "cp932", "preserve"][(selection - 1) % 3];
        return { encoding, applyToRemaining: selection > 3 };
      }
      write("Choose 1, 2, 3, 4, 5, or 6.\n");
    }
  } finally {
    prompt.close();
  }
}

export function createEncodingChooser(write) {
  return createBatchEncodingChooser((choice) =>
    askEncodingChoice(choice, write),
  );
}
