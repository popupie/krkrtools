import { scriptSource } from "./script-source.mjs";

// KAG's script-level text calls need the native font origin correction at
// the call site: some KAGLayer builds resolve their inherited drawText even
// when an instance property with the same name has been assigned.
export function adaptKagMessageText(raw) {
  let { text, encode } = scriptSource(raw);
  const code = text.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/gu,
    (match) => match.replace(/[^\r\n]/gu, " "),
  );
  const declaration = /\bclass\s+MessageLayer\b/u.exec(code);
  if (!declaration) return null;
  const bodyStart = code.indexOf("{", declaration.index);
  if (bodyStart < 0) return null;
  let depth = 1;
  let bodyEnd = bodyStart + 1;
  for (; bodyEnd < code.length && depth; bodyEnd += 1) {
    if (code[bodyEnd] === "{") depth += 1;
    if (code[bodyEnd] === "}") depth -= 1;
  }
  if (depth) return null;
  const messageCode = code.slice(declaration.index, bodyEnd);
  if (
    !/\bfunction\s+processCh\s*\(/u.test(messageCode) ||
    !/\blineLayerBase\b/u.test(messageCode)
  )
    return null;

  const hasLineAlias = /\bvar\s+ll\s*=\s*(?:this\s*\.\s*)?lineLayer\b/u.test(
    messageCode,
  );
  const calls = [
    ...messageCode.matchAll(
      /\b((?:this\s*\.\s*)?lineLayer|ll)\s*\.\s*drawText\s*\(/gu,
    ),
  ]
    .filter(
      (match) => !messageCode.slice(0, match.index).trimEnd().endsWith("."),
    )
    .filter((match) => match[1] !== "ll" || hasLineAlias);
  const edits = calls.map((match) => {
    const start = declaration.index + match.index;
    return {
      start,
      end: start + match[0].length,
      replacement: `global.krkrtoolsDrawLineText(${match[1]},`,
    };
  });

  // Internal KAG calls (for example locate and reline) can bypass the
  // compatibility wrapper when they composite the current line.
  const fixLine = /\bfunction\s+fixLineLayer\s*\(\s*\)\s*\{/u.exec(messageCode);
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const commitHook = Boolean(
    fixLine && !/\bglobal\s*\.\s*krkrtoolsCommitLine\s*\(/u.test(messageCode),
  );
  if (commitHook) {
    const start = declaration.index + fixLine.index + fixLine[0].length;
    edits.push({
      start,
      end: start,
      replacement: `${newline}\t\tglobal.krkrtoolsCommitLine(this);`,
    });
  }
  // Some KAG plugins draw speaker names directly on the message layer
  // rather than through processCh and its separate floating line layer.
  const directHook = Boolean(
    fixLine && !/\bfunction\s+drawText\s*\(/u.test(messageCode),
  );
  if (directHook) {
    const start = bodyEnd - 1;
    const replacement = [
      "",
      "\tfunction drawText(x, y, text, color) {",
      "\t\tvar result = super.drawText(...);",
      "\t\tglobal.krkrtoolsRecordDirectText(this, x, y, text, color);",
      "\t\treturn result;",
      "\t}",
      "",
    ].join(newline);
    edits.push({ start, end: start, replacement });
  }
  if (!edits.length) return null;
  for (const { start, end, replacement } of edits.sort(
    (a, b) => b.start - a.start,
  ))
    text = text.slice(0, start) + replacement + text.slice(end);
  return { data: encode(text), calls: calls.length, commitHook, directHook };
}
