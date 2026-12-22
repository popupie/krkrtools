import { installGamepads } from "./gamepad.mjs";
import { computeTextEntries } from "./text-overlay.mjs";
import { createKagCommands, createTjsBridge } from "./kag3-bridge.mjs";

export {
  decodeTjsResult,
  createKagCommands,
  createTjsBridge,
} from "./kag3-bridge.mjs";

// Browser controls for the generated KAG3 compatibility profile.
function fallbackRectFor(canvasRect) {
  const viewW =
    Number(window.innerWidth) || document.documentElement.clientWidth || 0;
  const viewH =
    Number(window.innerHeight) || document.documentElement.clientHeight || 0;
  if (!viewW || !viewH) return null;
  const hasCanvas =
    canvasRect && Number(canvasRect.width) > 0 && Number(canvasRect.height) > 0;
  const left = hasCanvas ? Number(canvasRect.left) : 0;
  const width = hasCanvas ? Number(canvasRect.width) : viewW;
  const top = hasCanvas ? Number(canvasRect.top) : 8;
  const bottom = hasCanvas ? Number(canvasRect.bottom) : viewH;
  const height = Math.min(Math.max(48, Math.round(viewH * 0.28)), 180);
  const stripTop = Math.max(top + 4, Math.min(bottom - 8 - height, bottom - 8));
  return {
    left: Math.round(left + 8),
    top: Math.round(stripTop),
    width: Math.max(1, Math.round(width - 16)),
    height: Math.round(Math.min(height, Math.max(1, bottom - stripTop - 4))),
  };
}

export function installKagControls() {
  const panel = document.createElement("aside");
  panel.id = "krkrtools-controls";
  panel.setAttribute("aria-label", "Game controls");
  panel.innerHTML = `<style>
#krkrtools-controls{position:fixed;top:8px;right:8px;z-index:15;background:#181b20ee;color:#eee;border:1px solid #555;border-radius:7px;padding:7px;font:13px system-ui;max-width:90vw}
#krkrtools-controls button,#krkrtools-controls select{font:inherit;margin:2px;padding:5px;color:#eee;background:#303640;border:1px solid #626a78;border-radius:4px}
#krkrtools-controls button:disabled{opacity:.45}#krkrtools-controls details>summary{cursor:pointer}
#krkrtools-menu{max-height:50vh;overflow:auto}#krkrtools-menu details{padding-left:12px}#krkrtools-menu button{display:block;text-align:left}
#krkrtools-text{position:fixed;left:0;top:0;z-index:14;box-sizing:border-box;background:transparent;color:transparent;border-radius:0;padding:0;white-space:pre-wrap;overflow-wrap:anywhere;pointer-events:none;user-select:none;opacity:0;overflow:hidden}
#krkrtools-status{max-width:360px;margin:3px 0 0;white-space:pre-wrap}
</style><details id="krkrtools-panel"><summary>Game controls</summary>
<button id="krkrtools-menu-toggle" type="button">Game menu</button>
<label>Slot <select id="krkrtools-slot"></select></label>
<button id="krkrtools-save" type="button" disabled>Save</button><button id="krkrtools-load" type="button" disabled>Load</button>
<p id="krkrtools-save-hint" hidden>Use the game's Save and Load screens.</p>
<div id="krkrtools-menu" hidden></div><p id="krkrtools-status" role="status"></p></details>`;
  document.body.append(panel);
  const overlay = document.createElement("div");
  overlay.id = "krkrtools-text";
  overlay.className = "krkrtools-text";
  overlay.setAttribute("aria-hidden", "true");
  document.body.append(overlay);
  const find = (id) => panel.querySelector(`#krkrtools-${id}`);
  const save = find("save"),
    load = find("load"),
    slot = find("slot");
  const status = (message) => {
    find("status").textContent = message;
  };
  let ready = false,
    busy = false,
    polling = false,
    stateError = false;
  const evaluate = createTjsBridge();
  installGamepads(evaluate);
  const commands = createKagCommands(evaluate, console);
  window.addEventListener("error", (event) =>
    commands.abort(new Error(event.message || "The game stopped.")),
  );
  const sync = () =>
    new Promise((resolve, reject) => {
      const fs = globalThis.Module?.FS;
      if (!fs?.syncfs) {
        reject(
          new Error("The supplied runtime has no save synchronization API."),
        );
        return;
      }
      try {
        const mount = fs.lookupPath("/persist").node.mount;
        if (
          mount.mountpoint !== "/persist" ||
          typeof mount.type.syncfs !== "function"
        )
          throw new Error(
            "The supplied runtime has no persistent save filesystem at /persist.",
          );
      } catch (error) {
        reject(error);
        return;
      }
      fs.syncfs(false, (error) => (error ? reject(error) : resolve()));
    });
  const action = async (work) => {
    if (busy) return;
    busy = true;
    save.disabled = load.disabled = true;
    try {
      await work();
    } catch (error) {
      status(error.message);
    } finally {
      busy = false;
    }
  };
  save.addEventListener("click", () =>
    action(async () => {
      await commands.run("save", Number(slot.value));
      await sync();
      status(`Saved in slot ${slot.selectedOptions[0].textContent}.`);
    }),
  );
  load.addEventListener("click", () =>
    action(async () => {
      await commands.run("load", Number(slot.value));
      status(`Loaded slot ${slot.selectedOptions[0].textContent}.`);
    }),
  );
  const renderMenu = (items, target) => {
    for (const item of items) {
      const caption = item.caption.replace(/\(&.\)|&/g, "");
      if (item.children.length) {
        const group = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = caption;
        group.append(summary);
        if (!item.enabled) {
          group.setAttribute("aria-disabled", "true");
          continue;
        }
        renderMenu(item.children, group);
        target.append(group);
      } else {
        const button = document.createElement("button");
        button.textContent = `${item.checked ? "✓ " : ""}${caption}`;
        button.disabled = !item.enabled;
        button.addEventListener("click", () =>
          action(async () => {
            if (!/^\d+(?:\.\d+)*$/.test(item.path))
              throw new Error("Invalid menu selection.");
            await commands.run("menu", item.path);
            await sync();
            find("menu").hidden = true;
            status("");
          }),
        );
        target.append(button);
      }
    }
  };
  find("menu-toggle").addEventListener("click", () =>
    action(async () => {
      const target = find("menu");
      if (!target.hidden) {
        target.hidden = true;
        return;
      }
      target.replaceChildren();
      renderMenu(JSON.parse(await evaluate("krkrtoolsMenus()")), target);
      target.hidden = false;
    }),
  );
  let lastState;
  const canvas = document.querySelector("#canvas, canvas");
  const updateTextOverlay = () => {
    if (!lastState) return;
    const text = String(lastState.text ?? "").replace(/\r\n?/gu, "\n");
    const layers = Array.isArray(lastState.layers) ? lastState.layers : [];
    const canvasRect = canvas?.getBoundingClientRect();
    const entries = computeTextEntries({
      canvasRect,
      windowWidth: lastState.windowWidth || canvas?.width,
      windowHeight: lastState.windowHeight || canvas?.height,
      layers,
    });
    if (!entries.length && text.trim()) {
      const rect = fallbackRectFor(canvasRect);
      if (rect)
        entries.push({
          text,
          rect,
          style: {
            fontFamily: "system-ui, serif",
            fontSize: "15px",
            lineHeight: "1.5",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          },
        });
    }
    const layout = JSON.stringify(entries);
    const history = String(Boolean(lastState.history));
    if (overlay.dataset.krkrtoolsHistory !== history)
      overlay.dataset.krkrtoolsHistory = history;
    if (overlay.dataset.krkrtoolsEntries !== layout)
      overlay.dataset.krkrtoolsEntries = layout;
    if (overlay.textContent !== text) overlay.textContent = text;
    if (!entries.length) {
      overlay.style.display = "none";
      return;
    }
    // Preserve the aggregate element for other existing readers, while the
    // per-entry layout gives the player the native line positions and styles.
    const left = Math.min(...entries.map(({ rect }) => rect.left));
    const top = Math.min(...entries.map(({ rect }) => rect.top));
    const right = Math.max(
      ...entries.map(({ rect }) => rect.left + rect.width),
    );
    const bottom = Math.max(
      ...entries.map(({ rect }) => rect.top + rect.height),
    );
    Object.assign(overlay.style, entries[0].style, {
      left: `${left}px`,
      top: `${top}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
      color: "transparent",
      display: "block",
      whiteSpace: "pre-wrap",
      overflowWrap: "anywhere",
    });
  };
  if (canvas && typeof ResizeObserver === "function") {
    new ResizeObserver(updateTextOverlay).observe(canvas);
  }
  window.addEventListener("resize", updateTextOverlay);
  const tick = async () => {
    if (
      busy ||
      polling ||
      document.hidden ||
      !globalThis.Module?.krkrzRuntimeReady
    )
      return;
    polling = true;
    try {
      const state = JSON.parse(
        await evaluate(`krkrtoolsState(${Number(slot.value)})`),
      );
      if (!state.ready || busy) return;
      if (stateError) {
        status("");
        stateError = false;
      }
      if (!ready) {
        const count = Math.max(
          1,
          Math.min(1000, Number(await evaluate("kag.numBookMarks"))),
        );
        if (busy) return;
        for (let i = 0; i < count; i++) {
          const option = document.createElement("option");
          option.value = String(i);
          option.textContent = String(i + 1);
          slot.append(option);
        }
        ready = true;
      }
      save.disabled = !state.canSave;
      load.disabled = !state.canLoad;
      save.hidden =
        load.hidden =
        slot.closest("label").hidden =
          Boolean(state.customSaveMenu);
      find("save-hint").hidden = !state.customSaveMenu;
      lastState = state;
      updateTextOverlay();
    } catch (error) {
      save.disabled = load.disabled = true;
      stateError = true;
      status(error.message);
    } finally {
      polling = false;
    }
  };
  setInterval(tick, 500);
}
