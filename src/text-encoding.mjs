import { readFile, writeFile } from "node:fs/promises";
import { extname } from "node:path";
import {
  detectText,
  encodeTextLosslessly,
  resolveWebTextOptions,
} from "./text/codec.mjs";

export {
  TEXT_ENCODING_TARGETS,
  TEXT_SOURCE_TARGETS,
  encodeShiftJis,
  hasUnicodeBom,
  resolveWebTextOptions,
  encodeTextLosslessly,
  detectText,
} from "./text/codec.mjs";

function preview(utf8, cp932) {
  const left = Array.from(utf8);
  const right = Array.from(cp932);
  let difference = 0;
  while (difference < left.length && left[difference] === right[difference]) {
    difference += 1;
  }
  if (difference === left.length && left.length === right.length) {
    difference = Math.max(
      0,
      left.findIndex((character) => character.codePointAt(0) > 127),
    );
  }
  const start = Math.max(0, difference - 40);
  return {
    utf8: left.slice(start, difference + 160).join(""),
    cp932: right.slice(start, difference + 160).join(""),
  };
}

export function formatEncodingChoice(choice) {
  return (
    `Ambiguous text encoding in ${JSON.stringify(choice.path)}.\n` +
    `UTF-8 version: ${JSON.stringify(choice.candidates.utf8)}\n` +
    `CP932 version: ${JSON.stringify(choice.candidates.cp932)}\n` +
    (choice.target
      ? `Save the selected text as ${choice.target === "utf8" ? "UTF-8" : "CP932"}.\n`
      : "")
  );
}

function validateChoice(selected) {
  if (!["utf8", "cp932", "preserve"].includes(selected))
    throw new Error("Encoding choice must be utf8, cp932, or preserve.");
  return selected;
}

export function createBatchEncodingChooser(ask) {
  const remainingChoices = new Map();
  return async (choice) => {
    if (remainingChoices.has(choice.type))
      return remainingChoices.get(choice.type);
    const { encoding, applyToRemaining } = await ask(choice);
    validateChoice(encoding);
    if (applyToRemaining) remainingChoices.set(choice.type, encoding);
    return encoding;
  };
}

export async function convertTextFiles(
  paths,
  options,
  { chooseEncoding, save, write = () => {} } = {},
) {
  const { textEncoding, textSource, automatic } =
    options.automatic !== undefined ? options : resolveWebTextOptions(options);
  if (textEncoding === "preserve")
    return { encoding: "preserve", converted: 0, skipped: 0, report: [] };
  const result = {
    encoding: automatic ? "auto" : textEncoding,
    converted: 0,
    skipped: 0,
    report: [],
  };
  for (const path of paths) {
    if (extname(path).toLowerCase() !== ".txt") continue;
    const original = await readFile(path);
    const detected = detectText(original, textSource);
    if (detected.utf8 !== undefined && detected.cp932 !== undefined) {
      // Ambiguous: both encodings parse. Ask the user, or keep the file.
      const choice = {
        type: "source",
        path,
        candidates: preview(detected.utf8, detected.cp932),
        target: textEncoding,
      };
      let selected = "preserve";
      if (chooseEncoding) {
        selected = validateChoice(await chooseEncoding(choice));
      } else {
        write(
          formatEncodingChoice(choice) +
            "Skipped. Choose an encoding through the CLI to continue.\n",
        );
      }
      if (selected === "preserve") {
        result.skipped += 1;
        result.report.push({
          path,
          source: "ambiguous",
          target: "preserve",
          skipped: true,
          reason: detected.reason,
        });
        continue;
      }
      detected.text = selected === "utf8" ? detected.utf8 : detected.cp932;
      detected.encoding = selected;
      delete detected.utf8;
      delete detected.cp932;
    }
    const text = detected.text;
    const sourceEncoding = detected.encoding;
    if (text === undefined) {
      if (textSource !== "auto") {
        throw new Error(`Cannot convert ${path}: ${detected.reason}.`);
      }
      write(
        `Skipped text conversion for ${path}: ${detected.reason}. Use --text-source cp932 or utf8 to specify the source encoding.\n`,
      );
      result.skipped += 1;
      result.report.push({
        path,
        source: "unknown",
        target: "preserve",
        skipped: true,
        reason: detected.reason,
      });
      continue;
    }
    if (sourceEncoding === textEncoding) {
      result.report.push({
        path,
        source: sourceEncoding,
        target: sourceEncoding,
        skipped: false,
      });
      continue;
    }
    let converted;
    try {
      converted = encodeTextLosslessly(text, textEncoding);
    } catch (cause) {
      throw new Error(
        `Cannot convert ${path} to ${textEncoding} without losing characters.`,
        { cause },
      );
    }
    if (converted.equals(original)) {
      result.report.push({
        path,
        source: sourceEncoding,
        target: textEncoding,
        skipped: false,
      });
      continue;
    }
    if (save) await save(path, converted);
    else await writeFile(path, converted);
    result.converted += 1;
    result.report.push({
      path,
      source: sourceEncoding,
      target: textEncoding,
      skipped: false,
    });
  }
  return result;
}

export function textConversionReport(result) {
  return {
    version: 1,
    mode: result.encoding,
    files: result.report.map((row) => ({
      path: row.path,
      source: row.source,
      target: row.target,
      skipped: row.skipped,
      ...(row.reason ? { reason: row.reason } : {}),
    })),
  };
}

export async function writeTextEncodingReport(
  report,
  { outputDir, save } = {},
) {
  if (!report?.files?.length) return;
  const bytes = `${JSON.stringify(report, null, 2)}\n`;
  if (save) await save("text-encoding-report.json", bytes);
  else if (outputDir)
    await writeFile(`${outputDir}/text-encoding-report.json`, bytes);
}
