import { inspectGameExecutables } from "./executables.mjs";
import { inspectGameScripts } from "./scripts.mjs";

export { decodeScript, inspectScript } from "./scripts.mjs";

function summarize(records, family = null) {
  const merged = new Map();
  for (const record of records) {
    const key = JSON.stringify([record.id, record.version, record.source]);
    const existing = merged.get(key);
    if (existing) existing.evidence.push(...record.evidence);
    else merged.set(key, { ...record, evidence: [...record.evidence] });
  }
  records = [...merged.values()].map((record) => ({
    ...record,
    evidence: [
      ...new Map(
        record.evidence.map((item) => [JSON.stringify(item), item]),
      ).values(),
    ],
  }));
  const ids = [...new Set(records.map((item) => item.id))];
  const versions = [
    ...new Set(records.map((item) => item.version).filter(Boolean)),
  ];
  return {
    ...(family ? { family } : {}),
    id: ids.length === 1 ? ids[0] : null,
    name: ids.length === 1 ? records[0].name : null,
    version: ids.length === 1 && versions.length === 1 ? versions[0] : null,
    detections: records,
  };
}

export async function classifyGame({ files, archives, executableFiles }) {
  const { engines, executableSecurity, warnings, executablesRead } =
    await inspectGameExecutables(files, executableFiles);
  const scripts = await inspectGameScripts(files, archives);
  const { frameworks, scriptsRead, scriptBytes } = scripts;
  warnings.push(...scripts.warnings);
  const notes = [];
  // A declared KAG generation is more specific than a matching KAG class.
  const declaredFrameworks = frameworks.some((item) => item.version)
    ? frameworks.filter((item) => item.version)
    : frameworks;
  const family =
    engines.length ||
    frameworks.length ||
    archives.length ||
    files.some((file) => /(?:^|\/)startup\.tjs$/iu.test(file.path))
      ? "KiriKiri"
      : null;
  const engine = summarize(engines, family);
  const framework = summarize(declaredFrameworks);
  if (!engine.id)
    notes.push(
      engines.length
        ? "Multiple engine variants were found."
        : "Engine generation and build are not established by XP3 or KAG scripts alone.",
    );
  if (new Set(engines.map((item) => item.version).filter(Boolean)).size > 1)
    notes.push(
      "Multiple engine build versions were found. No single version was selected.",
    );
  if (
    new Set(declaredFrameworks.map((item) => item.version).filter(Boolean))
      .size > 1
  )
    notes.push(
      "Multiple framework versions were found. Archive precedence was not assumed.",
    );
  notes.push(
    "Static identification does not establish browser/plugin compatibility. No executable or script was run.",
  );
  return {
    engine,
    framework,
    executableSecurity,
    notes,
    warnings,
    inspected: {
      executables: executablesRead,
      scripts: scriptsRead,
      scriptBytes,
    },
  };
}

export function formatClassification({
  engine,
  framework,
  executableSecurity = [],
  notes,
  warnings,
}) {
  const lines = [
    `Engine: ${engine.name ?? (engine.family ? "KiriKiri (generation unknown)" : "unknown")}; version: ${engine.version ?? "unknown"}`,
    `Framework: ${framework.name ?? "unknown"}; version: ${framework.version ?? "unknown"}`,
  ];
  for (const { source, securityOptions } of executableSecurity) {
    const flag = securityOptions?.forcedataxp3;
    const status =
      flag === 0
        ? "loose files allowed"
        : flag === 1
          ? "XP3 required"
          : "unknown";
    const evidence =
      flag === 0 || flag === 1
        ? ` (forcedataxp3=${flag}, ${securityOptions.records.map((record) => `0x${record.offset.toString(16)}`).join(", ")})`
        : "";
    lines.push(`Desktop assets (${source}): ${status}${evidence}`);
  }
  for (const category of [engine, framework])
    for (const detection of category.detections) {
      lines.push(
        `  ${detection.source}: ${detection.name}${detection.version ? ` ${detection.version}` : ""}`,
      );
      for (const evidence of detection.evidence)
        lines.push(`    ${evidence.field}: ${JSON.stringify(evidence.value)}`);
    }
  lines.push(
    ...notes.map((note) => `Note: ${note}`),
    ...warnings.map((warning) => `Warning: ${warning}`),
  );
  return lines;
}
