export const HELP = `krkrtools — standard KiriKiri XP3 and loose-file web exports

Usage:
  krkrtools inspect <game folder, XP3, or EXE> [--json]
  krkrtools plugins [--json]
  krkrtools list <XP3 or EXE>
  krkrtools modes
  krkrtools pack <folder> [options]
  krkrtools unpack <XP3, EXE, or folder> [options]
  krkrtools web <game folder> [options]
  krkrtools web <export folder> --migrate [options]
  krkrtools serve <web export or combined game folder> [--port N]

General options:
  -h, --help                  Show command help.
  -v, --version               Show the web export version this build produces.

Pack, unpack, and web options:
  -o, --out <path>            Write to a new path (default: a sibling named
                              <folder>.xp3, <input name> extracted, or <folder> web).

Pack options:
  -m, --mode <mode>           Choose a pack mode. Run krkrtools modes to list them.
  --no-compress               Store files without compression (same as --mode stored).

Unpack options:
  --max-bytes N               Maximum expanded bytes (default: 64 GiB).
  --text-encoding <auto|preserve|cp932|utf8>
                              .txt output encoding (default: auto, UTF-8).
  --text-source <auto|cp932|utf8>
                              .txt source encoding (default: auto).

Web options:
  -s, --separate <true|false> Create a standalone export (default: true).
                              Use false to create web/ inside the game folder.
                              Keeps required XP3 archives and unpacks eligible ones into data/.
  -r, --runtime <folder>      Use a local runtime first.
  --cache-dir <folder>        Runtime cache (default: ~/.cache/krkrtools, or XDG_CACHE_HOME).
  --ruffle <folder>           Use local Ruffle files for Flash (otherwise cached on demand).
  --offline                   Skip upstream checks.
  --archive <relative.xp3>    Override automatic selection. Repeat to add archives.
  --archive-lookup <mode>     auto (default), path, or basename for flat KAG patches.
  --compat <profile>          auto (default), none, or kag3 for older KAG browser APIs.
  --resources <folder>        Override the runtime resource/ sidecars.
  --encoding <name>           Script encoding (default: Shift_JIS).
  --entry <path>              Startup script (default: startup.tjs).
  --game-id <id>              Stable save identity when moving/re-exporting a game.
  --arg <option>              Repeat additional runtime options, e.g. --arg=-drawthread=1.
  --max-bytes N               Maximum expanded bytes (default: 64 GiB).
  --text-encoding <auto|preserve|cp932|utf8>
                              .txt output encoding (default: auto, UTF-8).
  --text-source <auto|cp932|utf8>
                              .txt source encoding (default: auto).
  --migrate                   Update an existing web export in place. Omit --out and --separate.

Serve options:
  -p, --port N                Choose a local port (default: 4178).

No game files are uploaded.
`;

const SHORT_OPTIONS = new Map([
  ["h", "help"],
  ["o", "out"],
  ["r", "runtime"],
  ["s", "separate"],
  ["m", "mode"],
  ["p", "port"],
  ["v", "version"],
]);

export const COMMAND_OPTIONS = {
  plugins: { flags: ["json"] },
  modes: {},
  pack: { flags: ["no-compress"], values: ["out", "mode"] },
  unpack: {
    values: ["out", "max-bytes", "text-encoding", "text-source"],
  },
  inspect: { flags: ["json"] },
  list: {},
  web: {
    flags: ["offline", "migrate"],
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
      "text-encoding",
      "text-source",
    ],
    repeat: ["archive", "arg"],
  },
  serve: { values: ["port"] },
};

export function optionsFor(
  values,
  { flags = [], values: names = [], repeat = [] },
) {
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

export function count(command, positional, amount) {
  if (positional.length !== amount)
    throw new Error(
      `${command} needs ${amount} positional value(s). Run krkrtools help.`,
    );
}

export function inputWithOverride(command, positional, override, name) {
  const [input, legacyValue] = positional;
  if (!input || positional.length > 2)
    throw new Error(`Usage: krkrtools ${command} <input> [--${name} <value>]`);
  if (legacyValue !== undefined && override !== undefined)
    throw new Error(`Specify the value for --${name} only once.`);
  return [input, override ?? legacyValue];
}

export function limit(value) {
  if (value === undefined) return undefined;
  if (
    !/^\d+$/u.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  )
    throw new Error("--max-bytes needs a positive safe integer.");
  return Number(value);
}
