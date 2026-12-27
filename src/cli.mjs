import { WEB_EXPORT_VERSION, PACK_MODES } from "./constants.mjs";
import { PLUGINS } from "./plugins/catalog.mjs";
import { packXp3 } from "./pack.mjs";
import { inspectPath, formatInspection } from "./inspect.mjs";
import { unpackPath } from "./unpack.mjs";
import { serveWebExport } from "./serve.mjs";
import {
  HELP,
  COMMAND_OPTIONS,
  optionsFor,
  count,
  inputWithOverride,
  limit,
} from "./cli/options.mjs";
import {
  createEncodingChooser,
  textConversionSummary,
} from "./cli/encoding-prompt.mjs";
import { createChecksumMismatchChooser } from "./cli/archive-prompt.mjs";
import { runWebCommand } from "./cli/web-command.mjs";

export { HELP } from "./cli/options.mjs";

export async function runCli(
  argv,
  { write: writeOverride = (message) => process.stderr.write(message) } = {},
) {
  const write = writeOverride;
  const choose = createEncodingChooser(write);
  const [command = "help", ...values] = argv;
  if (["help", "--help", "-h"].includes(command)) return HELP;
  if (["version", "--version", "-v"].includes(command))
    return WEB_EXPORT_VERSION;
  if (!Object.hasOwn(COMMAND_OPTIONS, command))
    throw new Error(`Unknown command: ${command}. Run krkrtools help.`);

  const { positional, options } = optionsFor(values, COMMAND_OPTIONS[command]);
  if (options.help) return HELP;
  if (options.version) return WEB_EXPORT_VERSION;
  if (command === "plugins") {
    count(command, positional, 0);
    return options.json
      ? JSON.stringify(PLUGINS, null, 2)
      : PLUGINS.map(
          (plugin) =>
            `${plugin.name}\t${plugin.status}\t${plugin.provides ?? plugin.limits ?? plugin.target ?? "A compatible implementation is required."}`,
        ).join("\n");
  }
  if (command === "modes") {
    count(command, positional, 0);
    return PACK_MODES.map((mode) => `${mode.name}  ${mode.label}`).join("\n");
  }
  if (command === "pack") {
    const [input, output] = inputWithOverride(
      command,
      positional,
      options.out,
      "out",
    );
    if (options.mode && options["no-compress"])
      throw new Error("Choose --mode or --no-compress, not both.");
    const result = await packXp3(input, output, {
      mode: options.mode,
      compress: options["no-compress"] ? false : undefined,
    });
    return `Packed ${result.files} files (${result.bytes} bytes).\nMode: ${result.mode.label}\nOutput: ${result.output}`;
  }
  if (command === "unpack") {
    const [input, output] = inputWithOverride(
      command,
      positional,
      options.out,
      "out",
    );
    const result = await unpackPath(input, output, {
      confirmChecksumMismatch: createChecksumMismatchChooser(write),
      maxBytes: limit(options["max-bytes"]),
      textEncoding: options["text-encoding"],
      textSource: options["text-source"],
      chooseEncoding: choose,
      write,
    });
    return (
      `Unpacked ${result.files} files (${result.bytes} bytes).` +
      textConversionSummary(result.textConversion) +
      (result.renamedFiles
        ? `\nMapped ${result.renamedFiles} long filename(s). Originals are recorded in .krkrtools-paths.json for repacking.`
        : "") +
      `\nOutput: ${result.output}`
    );
  }
  if (command === "inspect" || command === "list") {
    count(command, positional, 1);
    const result = await inspectPath(positional[0], {
      classify: command === "inspect",
    });
    if (options.json) return JSON.stringify(result, null, 2);
    if (command === "list") {
      if (result.kind !== "xp3")
        throw new Error("list expects one XP3 archive or embedded EXE.");
      return result.entries
        .map(
          (entry) =>
            `${entry.protected ? "Flagged. checksum required" : "Standard"}\t${entry.size}\t${entry.path}`,
        )
        .join("\n");
    }
    return formatInspection(result);
  }
  if (command === "web")
    return runWebCommand(positional, options, { choose, write });
  if (command === "serve") {
    const [input, port] = inputWithOverride(
      command,
      positional,
      options.port,
      "port",
    );
    if (port !== undefined && (!/^\d+$/u.test(port) || Number(port) > 65535))
      throw new Error("Port must be an integer between 0 and 65535.");
    const result = await serveWebExport(input, {
      port: port === undefined ? undefined : Number(port),
    });
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => result.server.close());
    return `Serving ${result.root}\nOpen: ${result.url}`;
  }
  throw new Error(`Unknown command: ${command}. Run krkrtools help.`);
}
