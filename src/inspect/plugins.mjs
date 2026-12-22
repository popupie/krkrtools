import { open } from "node:fs/promises";
import { basename } from "node:path";
import { readXp3Entry } from "../archive/xp3.mjs";
import { decodeTextStream } from "../text-stream.mjs";
import { getPlugin, pluginName } from "../plugins/catalog.mjs";
import { PLUGIN_SCAN_LIMITS, inspectPluginSource } from "./plugin-source.mjs";

export { PLUGIN_SCAN_LIMITS, inspectPluginSource } from "./plugin-source.mjs";

export async function detectGamePlugins({
  files = [],
  archives = [],
  nativeFiles = [],
  limits: overrides = {},
} = {}) {
  const limits = { ...PLUGIN_SCAN_LIMITS, ...overrides };
  for (const [key, n] of Object.entries(limits))
    if (
      !Object.hasOwn(PLUGIN_SCAN_LIMITS, key) ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      n > PLUGIN_SCAN_LIMITS[key]
    )
      throw new Error("Invalid plugin scan limit.");
  const modules = new Map(),
    warnings = [],
    unresolved = [],
    candidates = [];
  const scan = {
    scripts: 0,
    totalScriptFiles: 0,
    scriptBytes: 0,
    skippedScripts: 0,
    truncatedEvidence: false,
  };
  let evidence = 0;
  const warn = (source, message) => {
    if (warnings.length < limits.warnings) warnings.push({ source, message });
    else scan.truncatedEvidence = true;
  };
  function module(name) {
    const known = getPlugin(name),
      id = known?.id ?? pluginName(name);
    let entry = modules.get(id);
    if (!entry) {
      if (modules.size >= limits.modules) {
        scan.truncatedEvidence = true;
        return null;
      }
      entry = {
        id,
        name: known?.name ?? id,
        support: {
          status: known?.status ?? "unknown",
          ...(known?.provides ? { provides: known.provides } : {}),
          ...(known?.target ? { target: known.target } : {}),
          ...(known?.limits ? { limits: known.limits } : {}),
        },
        names: [],
        references: [],
        files: [],
      };
      modules.set(id, entry);
    }
    if (!entry.names.includes(name) && entry.names.length < 32)
      entry.names.push(name);
    return entry;
  }
  function collect(file) {
    const source = file.source ?? file.path;
    if (/\.(?:dll|tpm)$/iu.test(file.path)) {
      const entry = module(basename(file.path.replaceAll("\\", "/")));
      if (entry && entry.files.length < limits.perModule)
        entry.files.push({ source, bytes: file.size ?? file.bytes });
      else scan.truncatedEvidence = true;
    }
    if (
      /\.(?:tjs|ks)$/iu.test(file.path) &&
      !/(?:^|\/)_krkrtools\//iu.test(file.path)
    )
      candidates.push({ ...file, source });
  }
  for (const file of files) collect(file);
  for (const archive of archives)
    for (const entry of archive.entries)
      collect({
        path: entry.path,
        size: entry.size,
        archive,
        entry,
        source: `${archive.source ?? basename(archive.path)}>${entry.path}`,
      });
  for (const file of nativeFiles) collect(file);
  candidates.sort((a, b) => a.source.localeCompare(b.source, "en"));
  scan.totalScriptFiles = candidates.length;
  for (const file of candidates) {
    if (
      scan.scripts >= limits.scripts ||
      scan.scriptBytes + file.size > limits.totalBytes ||
      file.size > limits.scriptBytes
    ) {
      scan.skippedScripts++;
      warn(
        file.source,
        "Script skipped by the plugin inspection size/count limit.",
      );
      continue;
    }
    scan.scripts++;
    scan.scriptBytes += file.size;
    try {
      let bytes;
      if (file.archive)
        bytes = await readXp3Entry(file.archive, file.entry, {
          maxBytes: limits.scriptBytes,
        });
      else {
        const handle = await open(file.full, "r");
        try {
          if ((await handle.stat()).size !== file.size)
            throw new Error("Script changed after listing.");
          bytes = Buffer.alloc(file.size);
          let done = 0;
          while (done < bytes.length) {
            const read = await handle.read(
              bytes,
              done,
              bytes.length - done,
              done,
            );
            if (!read.bytesRead) throw new Error("Truncated script.");
            done += read.bytesRead;
          }
          if ((await handle.stat()).size !== file.size)
            throw new Error("Script changed while reading.");
        } finally {
          await handle.close();
        }
      }
      const decoded = decodeTextStream(bytes, {
        maxBytes: Math.min(
          limits.scriptBytes,
          limits.totalBytes - scan.scriptBytes + file.size,
        ),
      });
      scan.scriptBytes += Math.max(0, decoded.length - bytes.length);
      const found = inspectPluginSource(decoded, file.source, file.path);
      if (found.length === 512) scan.truncatedEvidence = true;
      for (const { name, ...reference } of found) {
        if (
          typeof name !== "string" ||
          !name ||
          name.length > 1024 ||
          /[\x00-\x1f\x7f]/u.test(name)
        ) {
          if (unresolved.length < limits.unresolved) unresolved.push(reference);
          else scan.truncatedEvidence = true;
          continue;
        }
        const entry = module(name);
        if (
          entry &&
          entry.references.length < limits.perModule &&
          evidence < limits.evidence
        ) {
          entry.references.push({ ...reference, value: name });
          evidence++;
        } else scan.truncatedEvidence = true;
      }
    } catch (error) {
      warn(file.source, error.message);
    }
  }
  const plugins = [...modules.values()].sort(
    (a, b) =>
      Number(b.references.length > 0) - Number(a.references.length > 0) ||
      a.id.localeCompare(b.id, "en"),
  );
  return {
    version: 1,
    plugins,
    unresolved,
    scan,
    limits,
    warnings,
    notes: [
      "References may be conditional, optional or inside uncalled functions. Bundled DLL/TPM files alone do not establish use.",
      "Dynamic names, aliases, generated code, custom loaders and unreadable/compiled scripts may hide additional plugins.",
      "Support statuses describe krkrtools' default web profile. A runtime may be different.",
    ],
  };
}

export function formatPluginDetection(report, { details = true } = {}) {
  if (!report) return [];
  const lines = ["Plugins (files and script references. Default web support):"];
  if (!report.plugins.length)
    lines.push(
      "  No plugin references or bundled DLL/TPM files found in the inspected files.",
    );
  for (const plugin of report.plugins) {
    lines.push(
      `  ${plugin.name}: ${plugin.support.status} (${plugin.references.length ? (plugin.files.length ? "referenced; bundled" : "referenced") : "bundled only"})`,
    );
    const refs = details ? plugin.references : plugin.references.slice(0, 1),
      files = details ? plugin.files : plugin.files.slice(0, 1);
    for (const ref of refs)
      lines.push(
        `    ${ref.source}:${ref.line}: ${ref.expression}${!details && plugin.references.length > 1 ? ` (+${plugin.references.length - 1} other references)` : ""}`,
      );
    for (const file of files)
      lines.push(
        `    Native file: ${file.source}${!details && plugin.files.length > 1 ? ` (+${plugin.files.length - 1} other files)` : ""}`,
      );
    if (plugin.support.limits)
      lines.push(`    Limits: ${plugin.support.limits}`);
  }
  if (report.unresolved.length) {
    lines.push(`Unresolved dynamic plugin loads: ${report.unresolved.length}`);
    if (details)
      for (const ref of report.unresolved)
        lines.push(`  ${ref.source}:${ref.line}: ${ref.expression}`);
  }
  lines.push(
    `Plugin scan: ${report.scan.scripts}/${report.scan.totalScriptFiles} scripts, ${report.scan.scriptBytes} bytes; ${report.scan.skippedScripts} skipped.`,
  );
  if (report.scan.truncatedEvidence)
    lines.push("Warning: Plugin evidence was truncated by the report limits.");
  for (const warning of report.warnings)
    lines.push(`Warning: ${warning.source}: ${warning.message}`);
  lines.push(...report.notes.map((note) => `Note: ${note}`));
  return lines;
}
