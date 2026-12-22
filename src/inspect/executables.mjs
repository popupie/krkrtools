import { extname } from "node:path";
import { inspectExecutable } from "./pe.mjs";

const MAX_EXES = 8;
const ENGINES = {
  krkr1: "KiriKiri1",
  krkr2: "KiriKiri2",
  krkrz: "KiriKiri Z",
  kirikiroid2: "Kirikiroid2",
};

function normalizedVersion(value) {
  const trimmed = value.trim();
  return /^\d{1,10}(?:\s*[.,]\s*\d{1,10}){1,3}$/u.test(trimmed)
    ? trimmed
        .split(/[.,]/u)
        .map((part) => String(Number(part.trim())))
        .join(".")
    : trimmed;
}

function engineId(text) {
  const value = text.normalize("NFKC");
  if (/\bKirikiroid2\b/iu.test(value)) return "kirikiroid2";
  const match =
    /(?:KiriKiri\)?\s*|吉里吉里(?:\[きりきり\])?\s*)([12Z])(?:\b|\s|実行)/iu.exec(
      value,
    );
  return match ? `krkr${match[1].toLowerCase()}` : null;
}

function namesEngine(text) {
  return /^(?:TVP\s*\(\s*)?(?:KiriKiri\)?\s*[12Z]|吉里吉里(?:\[きりきり\])?\s*[12Z]|Kirikiroid2)(?:\b|\s|実行)/iu.test(
    text.normalize("NFKC").trim(),
  );
}

export async function inspectGameExecutables(files, executableFiles) {
  const engines = [];
  const executableSecurity = [];
  const warnings = [];
  const exes =
    executableFiles ??
    files.filter((file) => extname(file.path).toLowerCase() === ".exe");
  if (exes.length > MAX_EXES)
    warnings.push(`Only the first ${MAX_EXES} executables were inspected.`);
  let executablesRead = 0;
  for (const file of exes.slice(0, MAX_EXES)) {
    try {
      const report = await inspectExecutable(file.full);
      executablesRead++;
      executableSecurity.push({
        source: file.path,
        securityOptions: report?.securityOptions ?? null,
      });
      if (!report) continue;
      warnings.push(
        ...report.warnings.map((message) => `${file.path}: ${message}`),
      );
      const detected = [];
      for (const resource of report.versions) {
        const identities = resource.strings.filter((item) =>
          ["FileDescription", "ProductName", "InternalName"].includes(item.key),
        );
        for (const identity of identities) {
          const id = engineId(identity.value);
          if (!id) continue;
          // ProductVersion may be the game's version, even in a standard engine.
          const fileVersions = resource.strings.filter(
            (item) => item.key === "FileVersion" && item.value.trim(),
          );
          const versionEvidence = resource.fileVersion
            ? [
                {
                  field: "VS_FIXEDFILEINFO.FileVersion",
                  value: resource.fileVersion,
                },
              ]
            : [];
          versionEvidence.push(
            ...fileVersions.map((item) => ({
              field: item.key,
              value: item.value,
            })),
          );
          // A game description merely mentioning KiriKiri does not make its
          // application version the engine build. Require an engine identity.
          const versions = namesEngine(identity.value)
            ? [
                ...new Set(
                  versionEvidence.map((item) => normalizedVersion(item.value)),
                ),
              ]
            : [];
          for (const version of versions.length ? versions : [null])
            detected.push({
              id,
              name: ENGINES[id],
              version,
              source: file.path,
              evidence: [
                { field: identity.key, value: identity.value },
                ...versionEvidence,
              ],
            });
        }
      }
      for (const value of report.strings) {
        const id = engineId(value);
        if (!id) continue;
        const existing = detected.find((item) => item.id === id);
        if (existing)
          existing.evidence.push({
            field: "embedded engine identification",
            value,
          });
        else
          detected.push({
            id,
            name: ENGINES[id],
            version: null,
            source: file.path,
            evidence: [{ field: "embedded engine identification", value }],
          });
      }
      engines.push(...detected);
    } catch (error) {
      warnings.push(`${file.path}: ${error.message}`);
    }
  }

  return { engines, executableSecurity, warnings, executablesRead };
}
