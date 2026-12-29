import { readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asciiLower, pathKey } from "../files.mjs";
import { pluginTableSource } from "../plugins/catalog.mjs";
import { MAX_SCRIPT_BYTES } from "./assets.mjs";
import { readKag3Source } from "./kag3-source.mjs";
import { kagArchivePathSource } from "./kag3-archive-paths.mjs";
import { adaptFontLoader } from "./fontselect.mjs";
import { adaptKagMessageText } from "./message-layer.mjs";
import {
  adaptMacroCalls,
  macroArgumentDeclarations,
} from "./macro-arguments.mjs";
import { particleSettingsSource } from "./particle.mjs";
import { startupRelaunchOptions } from "./startup.mjs";

async function configureStartup(
  { payload, manifestEntries },
  entry,
  launchArgs,
) {
  const startup = manifestEntries.get(pathKey(entry));
  if (startup && startup.bytes <= MAX_SCRIPT_BYTES) {
    const required = startupRelaunchOptions(
      await readFile(join(payload, startup.path)),
    );
    if (required) {
      for (const option of required) {
        const key = option.slice(0, option.indexOf("="));
        if (
          /^-(?:appname|orgname|webbase|webmanifest|datapath|startup|readencoding)$/iu.test(
            key,
          )
        )
          throw new Error(
            `Startup relaunch requests exporter-controlled option ${key}; a script adaptation is required.`,
          );
        const existing = launchArgs.find(
          (arg) => arg.split("=")[0].toLowerCase() === key.toLowerCase(),
        );
        if (existing && existing !== option)
          throw new Error(
            `Startup requires ${option}, but ${existing} was supplied. Remove the conflicting --arg or adapt the startup script.`,
          );
        if (!existing) launchArgs.push(option);
      }
      return {
        source: startup.path,
        args: required,
        evidence: "standard set_cmdline_opts self-relaunch recipe",
      };
    }
  }
  return null;
}

async function installBundledScripts(staging, { manifestEntries, install }) {
  if (
    [...manifestEntries.values()].some((file) =>
      file.path.startsWith("_krkrtools/"),
    )
  )
    throw new Error(
      "Game uses the reserved _krkrtools compatibility directory.",
    );
  const kag3 = join(staging, "kag3.tjs");
  await writeFile(kag3, await readKag3Source());
  await install("_krkrtools/kag3.tjs", kag3, "krkrtools:compat-kag3");
  await rm(kag3);
  for (const name of [
    "particle",
    "arrayex",
    "gamepad",
    "plugins",
    "fire",
    "flashplayer",
    "dialogs",
    "layerexsave",
    "json-reader",
  ])
    await install(
      `_krkrtools/${name}.tjs`,
      fileURLToPath(new URL(`./${name}.tjs`, import.meta.url)),
      `krkrtools:compat-${name}`,
    );
  const catalog = join(staging, "plugin-catalog.tjs");
  await writeFile(catalog, pluginTableSource());
  await install(
    "_krkrtools/plugin-catalog.tjs",
    catalog,
    "krkrtools:plugin-catalog",
  );
  await rm(catalog);
}

async function adaptFontScripts(
  staging,
  { payload, manifestEntries, install, scriptAdaptations },
) {
  const fontLoader = join(staging, "font-loader.tjs");
  for (const file of [...manifestEntries.values()]) {
    if (
      !/\.tjs$/iu.test(file.path) ||
      file.path.startsWith("_krkrtools/") ||
      file.bytes > MAX_SCRIPT_BYTES
    )
      continue;
    const adapted = adaptFontLoader(await readFile(join(payload, file.path)));
    if (!adapted) continue;
    await writeFile(fontLoader, adapted.data);
    scriptAdaptations.push({
      path: file.path,
      adapter: "krkr2compat-font-picker",
      originalSha256: file.sha256,
      evidence:
        "useKrkrZ loads win32dialog.tjs, k2compat.tjs, k2compat_fontselect.tjs in order",
    });
    await install(file.path, fontLoader, file.source, {
      allowOverride: true,
    });
  }
  await rm(fontLoader, { force: true });
  if (scriptAdaptations.length)
    await install(
      "_krkrtools/fontselect.tjs",
      fileURLToPath(new URL("./fontselect.tjs", import.meta.url)),
      "krkrtools:compat-fontselect",
    );
}

async function adaptMessageScripts(
  staging,
  { payload, manifestEntries, install, scriptAdaptations },
) {
  const messageLayerPatch = join(staging, "message-layer.tjs");
  for (const file of [...manifestEntries.values()]) {
    if (basename(file.path).toLowerCase() !== "messagelayer.tjs") continue;
    const adapted = adaptKagMessageText(
      await readFile(join(payload, file.path)),
    );
    if (!adapted) continue;
    await writeFile(messageLayerPatch, adapted.data);
    scriptAdaptations.push({
      path: file.path,
      adapter: adapted.calls
        ? "kag-native-text-baseline"
        : "kag-message-text-overlay",
      originalSha256: file.sha256,
      calls: adapted.calls,
      commitHook: adapted.commitHook,
      directHook: adapted.directHook,
    });
    await install(file.path, messageLayerPatch, file.source, {
      allowOverride: true,
    });
  }
  await rm(messageLayerPatch, { force: true });
}

async function adaptMacroScripts(
  staging,
  { payload, manifestEntries, install, scriptAdaptations },
  encoding,
) {
  const macroFiles = [...manifestEntries.values()].filter((file) =>
    /\.ks$/iu.test(file.path),
  );
  const macroFields = new Map();
  for (const file of macroFiles) {
    if (file.bytes > MAX_SCRIPT_BYTES)
      throw new Error(
        `Script exceeds the 16 MiB inspection limit: ${file.path}`,
      );
    for (const [name, fields] of macroArgumentDeclarations(
      await readFile(join(payload, file.path)),
      { encoding },
    )) {
      if (!macroFields.has(name)) macroFields.set(name, new Set());
      for (const field of fields) macroFields.get(name).add(field);
    }
  }
  const macroCall = join(staging, "macro-call.ks");
  for (const file of macroFiles) {
    if (!macroFields.size) break;
    const adapted = adaptMacroCalls(
      await readFile(join(payload, file.path)),
      macroFields,
      { encoding },
    );
    if (!adapted) continue;
    await writeFile(macroCall, adapted.data);
    scriptAdaptations.push({
      path: file.path,
      adapter: "kag-mutable-macro-arguments",
      originalSha256: file.sha256,
      calls: adapted.calls,
      fields: adapted.fields,
      evidence:
        "macro assigns mp fields and forwards arguments with *; declare missing fields as void at static calls",
    });
    await install(file.path, macroCall, file.source, {
      allowOverride: true,
    });
  }
  await rm(macroCall, { force: true });
}

async function installParticleSettings(
  staging,
  { payload, manifestEntries, install },
) {
  const particleSettings = join(staging, "particle-settings.tjs");
  for (const file of [...manifestEntries.values()]) {
    if (!/\.pee$/iu.test(file.path)) continue;
    if (file.bytes > 1024 * 1024)
      throw new Error(`Particle settings exceed 1 MiB: ${file.path}`);
    const raw = await readFile(join(payload, file.path));
    await writeFile(
      particleSettings,
      particleSettingsSource(raw, file.path),
      "ascii",
    );
    await install(
      `${file.path}.krkrtools.tjs`,
      particleSettings,
      "krkrtools:particle-settings",
    );
  }
  await rm(particleSettings, { force: true });
}

export async function installKagCompatibility({
  staging,
  assets,
  entry,
  launchArgs,
  encoding,
  flash,
  saveStorage,
}) {
  const { install } = assets;
  const startupOptions = await configureStartup(assets, entry, launchArgs);
  await installBundledScripts(staging, assets);
  await adaptFontScripts(staging, assets);
  await adaptMessageScripts(staging, assets);
  await adaptMacroScripts(staging, assets, encoding);
  await installParticleSettings(staging, assets);
  const launchEntry = "_krkrtools/startup.tjs";
  const bootstrap = join(staging, "bootstrap.tjs");
  const archivePaths = kagArchivePathSource(assets.manifestEntries.values());
  const startup = [
    `global.krkrtoolsFlashAvailable = ${Boolean(flash)};`,
    `global.krkrtoolsSaveStorage = ${JSON.stringify(saveStorage)};`,
    'Scripts.execStorage("_krkrtools/kag3.tjs");',
    archivePaths.trimEnd(),
    `Scripts.execStorage(${JSON.stringify(asciiLower(entry))});`,
    "",
  ].join("\n");
  await writeFile(
    bootstrap,
    archivePaths ? Buffer.from(`\ufeff${startup}`, "utf16le") : startup,
  );
  await install(launchEntry, bootstrap, "krkrtools:bootstrap");
  await rm(bootstrap);
  return { launchEntry, startupOptions };
}
