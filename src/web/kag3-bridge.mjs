// REPL results use TJS expression escaping, which also escapes apostrophes and
// supports C control escapes. Decode string literals without executing them.
export function decodeTjsResult(value) {
  if (typeof value !== "string") throw new Error("Invalid runtime response.");
  if (!value.startsWith('"')) return JSON.parse(value);
  if (!value.endsWith('"') || value.length < 2)
    throw new Error("Invalid runtime string.");
  const escapes = {
    a: "\x07",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    "\\": "\\",
    "'": "'",
    '"': '"',
  };
  let result = "";
  for (let i = 1; i < value.length - 1; i++) {
    const ch = value[i];
    if (ch === '"') throw new Error("Invalid runtime string.");
    if (ch !== "\\") {
      result += ch;
      continue;
    }
    const escape = value[++i];
    if (i >= value.length - 1) throw new Error("Invalid runtime escape.");
    if (escape === "x") {
      const hex = /^[0-9a-f]{1,4}/iu.exec(value.slice(i + 1))?.[0];
      if (!hex) throw new Error("Invalid runtime hex escape.");
      result += String.fromCharCode(Number.parseInt(hex, 16));
      i += hex.length;
    } else if (Object.hasOwn(escapes, escape)) result += escapes[escape];
    else throw new Error("Invalid runtime escape.");
  }
  return result;
}

export function createTjsBridge(getModule = () => globalThis.Module) {
  let pending = Promise.resolve();
  return (expression) => {
    const work = pending.then(async () => {
      const module = getModule();
      if (!module?.ccall || !module.krkrzRuntimeReady)
        throw new Error("The game is still loading.");
      // Restoring a bookmark can suspend through Asyncify. Serializing calls
      // also keeps polling out of the engine while that restore is pending.
      const raw = await module.ccall(
        "krkrz_repl_eval",
        "string",
        ["string"],
        [expression],
        { async: true },
      );
      const reply = JSON.parse(raw);
      if (!reply.ok)
        throw new Error(
          String(reply.error ?? "The game command failed.").replace(
            /^Error: /,
            "",
          ),
        );
      return decodeTjsResult(reply.result);
    });
    pending = work.catch(() => {});
    return work;
  };
}

export function createKagCommands(evaluate, logger) {
  let token = 0;
  const pending = new Map();
  const marker = "@krkrtools-command:";
  // Upstream replaces Module.print/printErr during initialization. Its native
  // Debug output ultimately uses these console channels; preserve both sinks.
  for (const channel of ["log", "error"]) {
    const previous = logger[channel];
    logger[channel] = function (...args) {
      const text = args.join(" ");
      const start = text.indexOf(marker);
      if (start >= 0) {
        try {
          const result = JSON.parse(text.slice(start + marker.length));
          const command = pending.get(result.token);
          if (command) {
            pending.delete(result.token);
            if (result.ok) command.resolve();
            else
              command.reject(
                new Error(result.error || "The game command failed."),
              );
          }
        } catch {}
      }
      if (previous) previous.apply(this, args);
    };
  }
  return {
    async run(operation, argument) {
      const id = ++token;
      const completed = new Promise((resolve, reject) =>
        pending.set(id, { resolve, reject }),
      );
      // Register the completion handler before the timer can deliver its event.
      const requested = evaluate(
        `krkrtoolsRequest(${JSON.stringify(operation)},${JSON.stringify(argument)},${id})`,
      );
      requested.catch((error) => {
        pending.get(id)?.reject(error);
        pending.delete(id);
      });
      await completed;
    },
    abort(error) {
      for (const command of pending.values()) command.reject(error);
      pending.clear();
    },
  };
}
