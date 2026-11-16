import { readFile } from "node:fs/promises";
import { formatPluginDetection } from "./inspect/plugins.mjs";
import { PLUGINS } from "./plugins/catalog.mjs";
import { packXp3 } from "./pack.mjs";
import { inspectPath, formatInspection } from "./inspect.mjs";
import { unpackPath } from "./unpack.mjs";
import { convertToWeb } from "./web.mjs";
import { serveWebExport } from "./serve.mjs";

export const HELP = `krkrtools — standard KiriKiri XP3 and loose-file web exports

Usage:
  krkrtools inspect <game folder, XP3, or EXE> [--json]
  krkrtools plugins [--json]
  krkrtools list <XP3 or EXE>
  krkrtools pack <folder> [options]
  krkrtools unpack <XP3, EXE, or folder> [options]
  krkrtools web <game folder> [options]
  krkrtools serve <web export or combined game folder> [--port N]

General options:
  -h, --help                Show command help.
  -v, --version             Show the krkrtools version.

Pack, unpack, and web options:
  -o, --out <path>          Write to a new path (default: a sibling named
                            <folder>.xp3, <input name> extracted, or <folder> web).

Pack options:
  --no-compress             Store files without compression.

Unpack options:
  --max-bytes N             Maximum expanded bytes (default: 64 GiB).

Web options:
  -s, --separate <true|false> Create a standalone export (default: true).
                             Use false to create web/ inside the game folder.
  -r, --runtime <folder>     Use a local runtime first.
  --cache-dir <folder>      Runtime cache (default: ~/.cache/krkrtools, or XDG_CACHE_HOME).
  --ruffle <folder>        Use local Ruffle files for Flash (otherwise cached on demand).
  --offline                Skip upstream checks.
  --archive <relative.xp3>   Override automatic selection.
  --archive-lookup <mode>   auto (default), path, or basename for flat KAG patches.
  --compat <profile>       auto (default), none, or kag3 for older KAG browser APIs.
  --resources <folder>      Override the runtime resource/ sidecars.
  --encoding <name>         Script encoding (default: Shift_JIS).
  --entry <path>            Startup script (default: startup.tjs).
  --game-id <id>            Stable save identity when moving/re-exporting a game.
  --arg <option>            Repeat additional runtime options, e.g. --arg=-drawthread=1.
  --max-bytes N             Maximum expanded bytes (default: 64 GiB).

Serve options:
  --port N                  Choose a local port (default: 4178).

No game files are uploaded.
`;

const SHORT_OPTIONS = new Map([
  ["h", "help"],
  ["o", "out"],
  ["r", "runtime"],
  ["s", "separate"],
  ["v", "version"],
]);

const COMMAND_OPTIONS = {
  plugins: { flags: ["json"] },
  pack: { flags: ["no-compress"], values: ["out"] },
  unpack: { values: ["out", "max-bytes"] },
  inspect: { flags: ["json"] },
  list: {},
  web: {
    flags: ["offline"],
    values: [
      "out",
      "separate",
      "runtime",
      "ruffle",
      "cache-dir",
      "resources",
      "encoding",
      "entry",
      "game-id",
      "archive-lookup",
      "compat",
      "max-bytes",
    ],
    repeat: ["archive", "arg"],
  },
  serve: { values: ["port"] },
};

function optionsFor(values, { flags = [], values: names = [], repeat = [] }) {
  const positional = [];
  const options = {};
  let ended = false;
  for (let i = 0; i < values.length; i++) {
    const item = values[i];
    if (item === "--" && !ended) {
      ended = true;
      continue;
    }
    if (ended || !item.startsWith("-") || item === "-") {
      positional.push(item);
      continue;
    }
    const split = item.indexOf("=");
    const option = split < 0 ? item : item.slice(0, split);
    const key = option.startsWith("--")
      ? option.slice(2)
      : SHORT_OPTIONS.get(option.slice(1));
    if (key === "help" || key === "version" || flags.includes(key)) {
      if (split >= 0 || key in options)
        throw new Error(`Invalid or repeated --${key}.`);
      options[key] = true;
      continue;
    }
    if (!names.includes(key) && !repeat.includes(key))
      throw new Error(`Unknown option: ${option}`);
    const value = split >= 0 ? item.slice(split + 1) : values[++i];
    if (
      !value ||
      value.startsWith("--") ||
      (split < 0 && key !== "arg" && /^-[a-z]/iu.test(value))
    )
      throw new Error(`--${key} needs a value.`);
    if (repeat.includes(key)) (options[key] ??= []).push(value);
    else {
      if (key in options)
        throw new Error(`--${key} may only be specified once.`);
      options[key] = value;
    }
  }
  return { positional, options };
}

function count(command, positional, amount) {
  if (positional.length !== amount)
    throw new Error(
      `${command} needs ${amount} positional value(s). Run krkrtools help.`,
    );
}

function inputWithOverride(command, positional, override, name) {
  const [input, legacyValue] = positional;
  if (!input || positional.length > 2)
    throw new Error(`Usage: krkrtools ${command} <input> [--${name} <value>]`);
  if (legacyValue !== undefined && override !== undefined)
    throw new Error(`Specify the value for --${name} only once.`);
  return [input, override ?? legacyValue];
}

async function toolVersion() {
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  return `krkrtools ${version}`;
}

function limit(value) {
  if (value === undefined) return undefined;
  if (
    !/^\d+$/u.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  )
    throw new Error("--max-bytes needs a positive safe integer.");
  return Number(value);
}

export async function runCli(
  argv,
  { write = (message) => process.stderr.write(message) } = {},
) {
  const [command = "help", ...values] = argv;
  if (["help", "--help", "-h"].includes(command)) return HELP;
  if (["version", "--version", "-v"].includes(command)) return toolVersion();
  if (!Object.hasOwn(COMMAND_OPTIONS, command))
    throw new Error(`Unknown command: ${command}. Run krkrtools help.`);

  const { positional, options } = optionsFor(values, COMMAND_OPTIONS[command]);
  if (options.help) return HELP;
  if (options.version) return toolVersion();
  if (command === "plugins") {
    count(command, positional, 0);
    return options.json
      ? JSON.stringify(PLUGINS, null, 2)
      : PLUGINS.map(
          (plugin) =>
            `${plugin.name}\t${plugin.status}\t${plugin.provides ?? plugin.limits ?? plugin.target ?? "A compatible implementation is required."}`,
        ).join("\n");
  }
  if (command === "pack") {
    const [input, output] = inputWithOverride(
      command,
      positional,
      options.out,
      "out",
    );
    const result = await packXp3(input, output, {
      compress: !options["no-compress"],
    });
    return `Packed ${result.files} files (${result.bytes} bytes).\nOutput: ${result.output}`;
  }
  if (command === "unpack") {
    const [input, output] = inputWithOverride(
      command,
      positional,
      options.out,
      "out",
    );
    const result = await unpackPath(input, output, {
      maxBytes: limit(options["max-bytes"]),
    });
    return (
      `Unpacked ${result.files} files (${result.bytes} bytes).\nOutput: ${result.output}` +
      (result.renamedFiles
        ? `\nMapped ${result.renamedFiles} long filename(s). Originals are recorded in .krkrtools-paths.json for repacking.`
        : "")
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
  if (command === "web") {
    const [input, output] = inputWithOverride(
      command,
      positional,
      options.out,
      "out",
    );
    const { separate } = options;
    if (separate !== undefined && separate !== "true" && separate !== "false")
      throw new Error("--separate must be true or false.");
    const result = await convertToWeb(input, output, {
      separate: separate !== "false",
      runtimeDir: options.runtime,
      ruffleDir: options.ruffle,
      resourcesDir: options.resources,
      encoding: options.encoding,
      runtimeCacheDir: options["cache-dir"],
      offline: Boolean(options.offline),
      onPlan: (plan) => {
        write(
          `Archives (${plan.archiveSelection}): ${plan.archives.join(" -> ") || "loose files"}\n`,
        );
        write(
          `Compatibility: ${plan.compatibility}; archive lookup: ${plan.archiveLookup}\n`,
        );
        if (plan.framework?.id === "kag3")
          write(
            `KAG3 evidence: ${plan.framework.detections.map((detection) => detection.source).join(", ")}\n`,
          );
      },
      onPluginReport: (report) =>
        write(
          `${formatPluginDetection(report, { details: false }).join("\n")}\n`,
        ),
      onRuntimeProgress: (event) => {
        if (event.type === "flash-upstream-check")
          write("Checking upstream Ruffle Flash runtime...\n");
        if (event.type === "flash-cache")
          write(`Using cached Ruffle ${event.version}: ${event.path}\n`);
        if (event.type === "flash-download")
          write(
            `Downloading Ruffle ${event.version} (Flash files remain lazy in the browser)...\n`,
          );
        if (event.type === "missing")
          write(
            `Runtime folder not found: ${event.path}. Resolving the default runtime.\n`,
          );
        if (event.type === "upstream-check")
          write("Checking upstream KiriKiri Z runtime...\n");
        if (event.type === "upstream-version")
          write(`Upstream runtime: ${event.id}\n`);
        if (event.type === "cache")
          write(`Using cached runtime: ${event.path}\n`);
        if (event.type === "download-start")
          write(
            `Downloading KiriKiri Z runtime (${(event.bytes / 1024 ** 2).toFixed(1)} MiB) to ${event.path}\n`,
          );
        if (event.type === "download-file")
          write(
            `Runtime file ${event.completed}/${event.total}: ${event.path}\n`,
          );
      },
      entry: options.entry,
      gameId: options["game-id"],
      archives: options.archive,
      archiveLookup: options["archive-lookup"],
      compatibility: options.compat,
      args: options.arg,
      maxBytes: limit(options["max-bytes"]),
    });
    return (
      `Created web export with ${result.files} loose game files (${result.gameBytes} bytes).\nRuntime files: ${result.bytes} bytes.\nRuntime: ${result.runtime.path}` +
      (result.plan.startupOptions
        ? `\nStartup options (${result.plan.startupOptions.source}): ${result.plan.startupOptions.args.join(" ")}`
        : "") +
      `\nOutput: ${result.output}`
    );
  }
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
