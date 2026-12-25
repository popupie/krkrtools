import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyAndHash, exists, listFiles, requireDirectory } from "../files.mjs";
import { resolveRuntime } from "../runtime/cache.mjs";
import { resolveRuffle } from "../plugins/flash/cache.mjs";
import {
  needsFlash,
  patchFlashVideoFactory,
} from "../plugins/flash/runtime.mjs";
import { generatedLauncherSource, scriptJson } from "./launcher.mjs";
import { SHARED_DATA_ROOT } from "./shared-data.mjs";

function scriptTags(html) {
  return [...html.matchAll(/<script\b[^>]*>[\s\S]*?<\/script>/giu)].map(
    ([tag]) => {
      const attribute = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(
        tag.slice(0, tag.indexOf(">") + 1),
      );
      return { tag, src: attribute?.[1] ?? attribute?.[2] ?? attribute?.[3] };
    },
  );
}

function encodeLooseAssetUrl(raw) {
  const value = String(raw);
  const scheme = value.indexOf("://");
  const slash = scheme < 0 ? 0 : value.indexOf("/", scheme + 3);
  if (slash < 0) return value;
  const rest = value.slice(slash);
  const query = rest.search(/[?#]/u);
  const path = query < 0 ? rest : rest.slice(0, query);
  const suffix = query < 0 ? "" : rest.slice(query);
  return (
    value.slice(0, slash) +
    path
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/") +
    suffix
  );
}

function resolveSharedAssetUrl(url) {
  const variants = globalThis.krkrtoolsAssetVariants;
  if (!variants?.size) return url;
  const base = new URL(KRKRZ_WEB_DEFAULT_WEBBASE, document.baseURI);
  const request = new URL(url, document.baseURI);
  if (
    request.origin !== base.origin ||
    !request.pathname.startsWith(base.pathname)
  )
    return url;
  const path = decodeURIComponent(request.pathname.slice(base.pathname.length));
  const variant = variants.get(path);
  return variant ? new URL(variant, base).href : url;
}

export function patchLooseAssetUrlFetch(source, sharedData) {
  const helper = `function krkrzEncodeLooseAssetUrl(raw){var value=String(raw),scheme=value.indexOf("://"),slash=scheme<0?0:value.indexOf("/",scheme+3);if(slash<0)return value;var rest=value.slice(slash),query=rest.search(/[?#]/),path=query<0?rest:rest.slice(0,query),suffix=query<0?"":rest.slice(query);return value.slice(0,slash)+path.split("/").map(encodeURIComponent).join("/")+suffix;}`;
  const fetch = "UTF8ToString(curl)";
  const prefetch = "webbase+list[idx++]";
  let patched = source;
  if (!source.includes("function krkrzEncodeLooseAssetUrl")) {
    if (!source.includes(`var url=${fetch};`) && !sharedData) return source;
    for (const expression of [fetch, prefetch]) {
      patched = patched.replace(
        `var url=${expression};`,
        `var url=krkrzEncodeLooseAssetUrl(${expression});`,
      );
    }
    patched = `${helper}${patched}`;
  }
  if (!sharedData) return patched;
  if (!patched.includes(`var url=krkrzEncodeLooseAssetUrl(${fetch});`))
    throw new Error(
      "Runtime lacks the loose-file fetch hook required for shared data/.",
    );
  for (const expression of [fetch, prefetch]) {
    patched = patched.replace(
      `var url=krkrzEncodeLooseAssetUrl(${expression});`,
      `var url=resolveSharedAssetUrl(krkrzEncodeLooseAssetUrl(${expression}));`,
    );
  }
  return `${resolveSharedAssetUrl.toString()}\n${patched}`;
}

async function validateRuntime(runtimeDir, resourcesDir, compatibility) {
  const root = await requireDirectory(runtimeDir);
  const htmlPath = (await exists(join(root, "krkrz.html")))
    ? join(root, "krkrz.html")
    : join(root, "index.html");
  for (const name of ["krkrz.js", "krkrz.wasm", "krkrz.data"]) {
    if (!(await lstat(join(root, name))).isFile())
      throw new Error(`Runtime is missing ${name}.`);
  }
  if ((await lstat(join(root, "krkrz.js"))).size > 64 * 1024 * 1024)
    throw new Error("Runtime JavaScript exceeds 64 MiB.");
  const html = await readFile(htmlPath, "utf8");
  const js = await readFile(join(root, "krkrz.js"), "utf8");
  const engineScripts = scriptTags(html).filter((script) =>
    /^(?:\.\/)?krkrz\.js(?:\?.*)?$/u.test(script.src ?? ""),
  );
  if (engineScripts.length !== 1 || html.includes("{{{ SCRIPT }}}"))
    throw new Error(
      "Supply a built krkrz_web runtime with one classic krkrz.js script, not its source template.",
    );
  if (
    !js.includes("KRKRZ_WEB_DEFAULT_WEBBASE") ||
    !js.includes("KRKRZ_WEB_RESOURCE_BASE")
  )
    throw new Error(
      "Runtime lacks the krkrz_web loose-file/sidecar loader. Build a compatible shared runtime.",
    );
  if (
    compatibility === "kag3" &&
    (!js.includes("krkrz_repl_eval") ||
      !/Module\s*(?:\[\s*["']ccall["']\s*\]|\.ccall)\s*=/u.test(js) ||
      !/Module\s*(?:\[\s*["']FS["']\s*\]|\.FS)\s*=/u.test(js) ||
      !js.includes("syncfs"))
  )
    throw new Error(
      "The kag3 profile needs a runtime exporting krkrz_repl_eval, ccall and FS.syncfs.",
    );
  const moduleFile = await open(join(root, "krkrz.wasm"), "r");
  const header = Buffer.alloc(8);
  try {
    await moduleFile.read(header, 0, 8, 0);
  } finally {
    await moduleFile.close();
  }
  if (!header.equals(Buffer.from([0, 97, 115, 109, 1, 0, 0, 0])))
    throw new Error("Runtime has an invalid wasm32 module header.");
  const resources = await requireDirectory(
    resourcesDir ?? join(root, "resource"),
  );
  const resourceFiles = await listFiles(resources);
  if (
    !resourceFiles.length ||
    !resourceFiles.some((file) => file.path === "config.cf")
  )
    throw new Error(
      "Runtime resources need config.cf and the engine's messages/fonts/scripts.",
    );
  return {
    root,
    html,
    engineTag: engineScripts[0].tag,
    resources,
    resourceFiles,
    jspi: js.includes("WebAssembly.Suspending") && !js.includes("Asyncify"),
  };
}

export async function resolveBrowserRuntime({
  source,
  runtimeDir,
  runtimeCacheDir,
  offline,
  onRuntimeProgress,
  resourcesDir,
  compatibility,
  ruffleDir,
  manifestEntries,
  pluginReport,
}) {
  const resolvedRuntime = await resolveRuntime({
    runtimeDir,
    cacheDir: runtimeCacheDir,
    offline,
    excludeRoot: source,
    onProgress: onRuntimeProgress,
  });
  const runtime = await validateRuntime(
    resolvedRuntime.path,
    resourcesDir,
    compatibility,
  );
  const managedRuntimeFiles = resolvedRuntime.files
    ? new Set(resolvedRuntime.files)
    : null;
  if (managedRuntimeFiles && !resourcesDir)
    runtime.resourceFiles = runtime.resourceFiles.filter((file) =>
      managedRuntimeFiles.has(`resource/${file.path}`),
    );
  const flashNeeded =
    Boolean(ruffleDir) ||
    needsFlash([...manifestEntries.values()], []) ||
    pluginReport.plugins.some(
      (plugin) =>
        ["krflash", "flashplayer"].includes(plugin.id) &&
        plugin.references.length,
    );
  const flash = flashNeeded
    ? await resolveRuffle({
        ruffleDir,
        cacheDir: runtimeCacheDir,
        offline,
        onProgress: onRuntimeProgress,
      })
    : null;
  return { resolvedRuntime, runtime, managedRuntimeFiles, flash };
}

export async function installBrowserRuntime({
  staging,
  browserRuntime,
  compatibility,
  id,
  launchArgs,
  gameRoot,
  revision,
  saveStorage,
  launchEntry,
  encoding,
}) {
  const { runtime, managedRuntimeFiles, flash } = browserRuntime;
  const sharedData = gameRoot === SHARED_DATA_ROOT;
  let flashPatch = null;
  const runtimeFiles = (await listFiles(runtime.root)).filter(
    (file) =>
      (!managedRuntimeFiles || managedRuntimeFiles.has(file.path)) &&
      ((/^krkrz(?:\.[^/]+)+$/u.test(file.path) &&
        !/\.(?:html|map)$/u.test(file.path)) ||
        /^.*worker.*\.(?:js|mjs)$/u.test(file.path) ||
        /^(?:(?:third[_-]party[_-])?notices?|licenses?|copying)(?:[./_-]|$)/iu.test(
          file.path,
        )),
  );
  const runtimeHashes = [];
  for (const file of runtimeFiles) {
    const target = join(staging, file.path);
    let original = await copyAndHash(file.full, target);
    if (file.path === "krkrz.js") {
      const patched = patchLooseAssetUrlFetch(
        await readFile(target, "utf8"),
        sharedData,
      );
      await writeFile(target, patched);
      original = {
        bytes: Buffer.byteLength(patched),
        sha256: createHash("sha256").update(patched).digest("hex"),
      };
    }
    if (flash && file.path === "krkrz.js") {
      const patched = patchFlashVideoFactory(await readFile(target, "utf8"));
      await writeFile(target, patched);
      const bytes = Buffer.byteLength(patched),
        sha256 = createHash("sha256").update(patched).digest("hex");
      flashPatch = {
        adapter: "html-video-swf-factory",
        originalSha256: original.sha256,
        sha256,
      };
      runtimeHashes.push({ path: file.path, bytes, sha256 });
    } else runtimeHashes.push({ path: file.path, ...original });
  }
  if (flash) {
    for (const file of flash.files)
      runtimeHashes.push({
        path: `lib/ruffle/${file.path}`,
        ...(await copyAndHash(
          join(flash.path, file.path),
          join(staging, "lib/ruffle", file.path),
        )),
      });
    runtimeHashes.push({
      path: "lib/flash.mjs",
      ...(await copyAndHash(
        fileURLToPath(new URL("./flash.mjs", import.meta.url)),
        join(staging, "lib/flash.mjs"),
      )),
    });
  }
  for (const file of runtime.resourceFiles) {
    const path = `resource/${file.path}`;
    runtimeHashes.push({
      path,
      ...(await copyAndHash(file.full, join(staging, path))),
    });
  }
  if (compatibility === "kag3") {
    for (const name of [
      "kag3.mjs",
      "gamepad.mjs",
      "text-overlay.mjs",
      "kag3-bridge.mjs",
    ]) {
      const path = `lib/${name}`;
      runtimeHashes.push({
        path,
        ...(await copyAndHash(
          fileURLToPath(new URL(name, import.meta.url)),
          join(staging, path),
        )),
      });
    }
  }
  const runtimeHash = createHash("sha256")
    .update(JSON.stringify(runtimeHashes))
    .digest("hex");
  await writeFile(
    join(staging, "resource.list"),
    `${JSON.stringify(runtime.resourceFiles.map((file) => file.path))}\n`,
  );
  await mkdir(join(staging, "lib"), { recursive: true });
  await writeFile(
    join(staging, "lib", "launch.mjs"),
    generatedLauncherSource(
      id,
      runtimeHash,
      runtime.jspi,
      launchArgs,
      compatibility,
      flash ? gameRoot : null,
      revision,
      sharedData,
    ),
  );
  // Target the runtime's IDBFS mount explicitly. Some older web builds treat
  // user:// as a literal MEMFS filename even though they mount /persist.
  const defaultArgs = [
    "-bitmappoolsize=128",
    "-filepoolsize=32",
    "-krkrzpoolsize=64",
    "-soundpoolsize=16",
    ...launchArgs,
    `-orgname=krkrtools`,
    `-appname=${id}`,
    `-datapath=${saveStorage}`,
    `-startup=${launchEntry}`,
    `-readencoding=${encoding}`,
  ];
  await writeFile(
    join(staging, "webconfig.js"),
    [
      "// Generated by krkrtools; game files are fetched through web:// on demand.",
      "var KRKRZ_WEB_DATA_XP3 = false;",
      "var KRKRZ_WEB_DATA_PRELOAD = false;",
      'var KRKRZ_WEB_RESOURCE_BASE = "resource/";',
      `var KRKRZ_WEB_DEFAULT_WEBBASE = ${scriptJson(gameRoot)};`,
      `var KRKRZ_WEB_DEFAULT_ARGS = ${scriptJson(defaultArgs.join(" "))};`,
      "",
    ].join("\n"),
  );
  let html = runtime.html.replace(
    runtime.engineTag,
    '<script type="module" src="lib/launch.mjs"></script>',
  );
  for (const script of scriptTags(html)) {
    if (/^(?:\.\/)?coi-serviceworker\.js(?:\?.*)?$/u.test(script.src ?? ""))
      html = html.replace(script.tag, "");
  }
  if (
    !scriptTags(html).some((script) =>
      /^(?:\.\/)?webconfig\.js(?:\?.*)?$/u.test(script.src ?? ""),
    )
  )
    html = html.replace(
      /<head\b[^>]*>/iu,
      '$&<script src="webconfig.js"></script>',
    );
  await writeFile(join(staging, "index.html"), html);
  return { runtimeHashes, runtimeHash, flashPatch };
}
