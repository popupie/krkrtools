# krkrtools (WIP)

krkrtools is a command line tool for KiriKiri games. It can check game files, unpack supported archives, pack folders into archives, and create a website with KiriKiri Z Web.

Use krkrtools only with games you own or have permission to work with.

## Choose a command

- `inspect` shows the engine, framework versions, and archive details.
- `list` lists the files in one archive without extracting it.
- `modes` shows all supported pack modes.
- `plugins` lists known plugins and their web compatibility.
- `unpack` extracts original named assets from XP3 files or embedded EXEs.
- `pack` creates an XP3 archive from a folder.
- `web` creates a [KiriKiri Z Web](https://github.com/kirikiri-z-web/zakiri)
  website.
- `serve` starts a local web server for testing or playing an export.

## Install

krkrtools needs Node.js 22 or newer and pnpm 10 or newer. There are no
third-party JavaScript dependencies to install. Make the krkrtools command
available on your computer:

```sh
pnpm link -g
```

Use `--help` to see available commands and `--version` to check the installed
krkrtools version.

```sh
krkrtools --help
krkrtools --version
```

The short forms are `-h` and `-v`.

The [hello example](examples/hello/startup.tjs) is a small source project for
trying the commands without game assets.

## Inspect

Check a game folder, `startup.tjs`, or an archive:

```sh
krkrtools inspect "/path/to/Game"
krkrtools inspect "/path/to/data.xp3" --json
krkrtools list "/path/to/data.xp3"
```

The report shows the engine and framework versions it can detect, with the
supporting file and field or script declaration. Inspect the original game
folder when possible: an XP3 or KAG script alone cannot identify the engine
generation. Detection does not establish browser compatibility.

## Create a website

### Create a separate copy

By default, `web` creates a new folder and does not change the original game:

```sh
krkrtools web "/path/to/Game" --out "./output/Web Game"
```

The default is `--separate true`. If you omit `--out` (`-o`), the tool adds
` web` to the game folder's name.

krkrtools finds `startup.tjs` and converts loose files, or loads `data.xp3` and
any sibling asset archives (`chara.xp3`, `dungeon.xp3`, `voice.xp3`), then
contiguous `patch.xp3`, `patch2.xp3`, etc. (or `patch_0.xp3`, `patch_1.xp3`,
etc.) in numeric order. A detected KAG3 declaration enables its compatibility
adapters and flat patch lookup.

If the base archives conflict, nested archives appear, gaps exist, or mixed
patch naming conventions are found, select every required archive in load
order, base first and patches last:

```sh
krkrtools web "/path/to/Game" \
  --archive data.xp3 --archive patch.xp3
```

Use `-r` (`--runtime`) to use a local copy of the runtime ZIP, and pass
`--offline` to skip the upstream metadata check. Use `--cache-dir` to choose a
different runtime cache (default: `~/.cache/krkrtools`, with `XDG_CACHE_HOME`
support).

### Share one game folder

Use `--separate false` or `-s false` to keep the desktop game and website in
the same game folder:

```sh
krkrtools web "/path/to/Game" --separate false
krkrtools serve "/path/to/Game"
```

This adds a `web/` folder. The desktop EXE and the browser both use the
existing game folder.

For a desktop executable that permits unpacked assets, krkrtools can extract
the complete original archive set into `data/` and share unmodified assets
with the browser export. The original archives are removed after both
versions have been published. Games that enforce XP3 loading, executables
whose setting cannot be verified, and games whose original data cannot be
faithfully laid out in `data/` keep their XP3 files in a combined export.

### Migrate an existing web export

Use `--migrate` to update an existing export in place:

```sh
krkrtools web "/path/to/Web Game" --migrate
```

For a combined export, pass either the game folder or its `web/` folder:

```sh
krkrtools web "/path/to/Game" --migrate
```

`--migrate` requires no `--out` and no `--separate`. Existing browser saves
remain accessible at the same website origin (protocol, hostname and port).
See the update detail in [Web export version](#web-export-version).

### Browser text overlay contract

The browser export does **not** paint the game's message text itself. It
publishes a single zero-paint contract element, `#krkrtools-text`, positioned
over the game's own message layers, so a host (a player) can observe it and
render its own selectable overlay. The element tracks the live game state
and canvas resizing.

The contract element:

- publishes the union of visible message rectangles and the full message
  text for existing readers,
- exposes `data-krkrtools-entries`, a JSON array of individual text entries
  with `text`, `rect`, `style` and an optional `nativeLine` flag. Native lines
  retain their KAG glyph advances and positions, including automatic line
  breaks and `[locate]`, and should be rendered without browser wrapping,
- carries the game's own font face, size, line height, line spacing and pitch,
  emoji-safe (emoji fonts are inserted before the generic fallback),
- honours the game's bold, alignment, color and margins,

Custom message layers can use the available layer geometry or a bottom
strip of the game canvas when geometry is unavailable. The Browser Player
uses the individual entries for placement and preserves the complete message
for its text log. Import the export folder into the player on localhost or
HTTPS. Both the player page and its game iframe require cross-origin
isolation for the Wasm runtime. The player service worker can also apply the
required headers on a static host.

### Text file encoding

`unpack`, `web`, and `web --migrate` support `--text-encoding auto` (the
default), `preserve`, `cp932`, and `utf8`. With `auto`, each `.txt` asset is
inspected for UTF-8, CP932 (Shift JIS) and common UTF-16 encodings, and saved
as UTF-8. Ambiguous files — where both UTF-8 and CP932 are valid interpretations
— are reported and kept in place unless a chooser is supplied.

Use an explicit target when the game's required encoding is known. For example,
convert UTF-8 dialogue assets to CP932 while extracting a game:

```sh
krkrtools unpack "/path/to/data.xp3" --out "/path/to/Unpacked" --text-encoding cp932 --text-source utf8
```

`--text-source auto` detects source encodings and asks when both UTF-8 and
CP932 are valid interpretations. Use `--text-source utf8` or `cp932` for a
known source.

Conversion reports are written as `text-encoding-report.json` next to the
exported files when any `.txt` asset is converted or skipped.

### Test the website

For a web export:

```sh
krkrtools serve "./output/Web Game"
```

For a combined export:

```sh
krkrtools serve "/path/to/Game"
```

The server prints the link to open and uses port `4178` by default. Use
`--port` (`-p`) to choose a different port.

## Unpack

Unpack one archive:

```sh
krkrtools unpack "/path/to/data.xp3" --out "./output/data extracted"
```

Unpack the archives found through a game executable:

```sh
krkrtools unpack "/path/to/Game.exe" -o "./output/Unpacked Game"
```

If you omit `--out`, krkrtools creates a sibling folder named after the input
with ` extracted` appended.

The output for `data.xp3` contains its original named assets:

```text
data extracted/
  startup.tjs
  scenario/start.ks
  background/room.png
  voice/001.ogg
```

Original bytes and formats are preserved. Compiled or encoded scripts are not
automatically decoded. Long filenames may need a reversible mapping recorded
in `.krkrtools-paths.json`.

## Pack

Pack one folder into one archive:

```sh
krkrtools pack "/path/to/data" --out "./output/data.xp3"
```

Choose another pack mode with `--mode` (`-m`). Run `krkrtools modes` to list
supported modes.

```sh
krkrtools pack "/path/to/data" --mode best
```

Packing keeps filenames and subdirectories and compresses files when useful.
Use `--no-compress` to store all files without compression (the same as
`--mode stored`).

## Privacy and licenses

Game files stay on your computer. krkrtools does not upload them.

KiriKiri Z Web is a separate project with its own license and usage rules.
Runtime files are not included in this package.

## Notes

- This is an unofficial player for user-provided web game exports. It is not
  affiliated with or endorsed by the KiriKiri project.
- This project is a work in progress. The source code structure, features, and
  supported formats may change over time. The approach to
  [privacy](#privacy-and-licenses) will remain unchanged.
- Web conversion is experimental. Native Windows plugins are not converted, and
  KiriKiri1 playback is not established. KiriKiri2 compatibility depends on the
  scripts and plugins working with the Z runtime.

## Web export version

- `2026.12.22`: Includes export versioning and migration, text encoding conversion, pack modes, native KAG glyph baseline correction, and overlays.
