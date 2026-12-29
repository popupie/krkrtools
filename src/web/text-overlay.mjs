// Pure text-overlay geometry and style helpers.
// These helpers turn the engine's per-message-layer geometry and font data
// into an exact rectangle and computed style for the #krkrtools-text div.
// They are DOM-free so they can be tested in plain Node.

// Full hex color, e.g. 16777215 -> "#ffffff". Unknown values fall back to
// the engine's default text color (white) so a missing layer color never
// hides the text.
export function hexColor(chColor) {
  if (chColor === null || chColor === undefined || chColor === "")
    return "#ffffff";
  const n = Number(chColor);
  if (!Number.isFinite(n)) return "#ffffff";
  const v = Math.max(0, Math.min(0xffffff, Math.round(n)));
  return "#" + v.toString(16).padStart(6, "0");
}

// The game may name a font the browser cannot load (e.g. a Windows face).
// Insert emoji fonts before the generic fallback so emoji always render as
// emoji, exactly as the engine draws them.
export function fontFamilyWithEmoji(face) {
  const trimmed = typeof face === "string" ? face.trim() : "";
  const family = trimmed ? '"' + trimmed.split('"').join('\\"') + '"' : "";
  const emoji = [
    '"Apple Color Emoji"',
    '"Segoe UI Emoji"',
    '"Noto Color Emoji"',
    '"Noto Sans Symbols 2"',
  ];
  return [family, ...emoji, "serif"].filter(Boolean).join(", ");
}

export function textAlignFor(align) {
  const n = Number(align);
  if (n === 0) return "center";
  if (n === 1) return "right";
  return "left";
}

// Union of the text-bearing message layers, mapped from engine window
// coordinates to viewport CSS pixels through the canvas rect. Canvas keeps
// its aspect ratio, so a single scale factor applies to both axes.
export function computeTextRect({
  canvasRect,
  windowWidth,
  windowHeight,
  layers,
}) {
  if (!canvasRect || !Array.isArray(layers) || !layers.length) return null;
  const winW = Number(windowWidth);
  const winH = Number(windowHeight);
  // The window size is the only way to map engine coordinates to screen
  // pixels. If it is unavailable, do not invent a position: the caller
  // falls back instead of faking the game's text location.
  if (
    !Number.isFinite(winW) ||
    !Number.isFinite(winH) ||
    winW <= 0 ||
    winH <= 0
  )
    return null;
  const scaleX = Number(canvasRect.width) / winW;
  const scaleY = Number(canvasRect.height) / winH;
  if (
    !(scaleX > 0) ||
    !(scaleY > 0) ||
    !Number.isFinite(scaleX) ||
    !Number.isFinite(scaleY)
  )
    return null;
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity;
  for (const layer of layers) {
    const l = Number(layer?.left),
      t = Number(layer?.top);
    const w = Number(layer?.width),
      h = Number(layer?.height);
    if (
      !Number.isFinite(l) ||
      !Number.isFinite(t) ||
      !Number.isFinite(w) ||
      !Number.isFinite(h)
    )
      continue;
    if (w <= 0 || h <= 0) continue;
    // Clamp the layer to the visible window. The engine clips off-window
    // geometry, so the overlay must match the visible area: a frame image
    // larger than the box it anchors (e.g. a 968px-tall frame on a 200px-
    // tall box) would otherwise extend the overlay past the window.
    const cl = Math.max(0, l);
    const ct = Math.max(0, t);
    const cr = Math.min(winW, l + w);
    const cb = Math.min(winH, t + h);
    if (cr <= cl || cb <= ct) continue;
    left = Math.min(left, cl);
    top = Math.min(top, ct);
    right = Math.max(right, cr);
    bottom = Math.max(bottom, cb);
  }
  if (
    !Number.isFinite(left) ||
    !Number.isFinite(top) ||
    right <= left ||
    bottom <= top
  )
    return null;
  return {
    left: Number(canvasRect.left) + left * scaleX,
    top: Number(canvasRect.top) + top * scaleY,
    width: (right - left) * scaleX,
    height: (bottom - top) * scaleY,
    scale: scaleX,
  };
}

// Keep native line positions and independent layers. A line's width is its
// actual glyph advance, so a browser must not wrap it again.
export function computeTextEntries({
  canvasRect,
  windowWidth,
  windowHeight,
  layers,
}) {
  const entries = [];
  for (const layer of layers ?? []) {
    if (!layer?.text) continue;
    const runs = Array.isArray(layer.runs) ? layer.runs : [];
    if (runs.length) {
      for (const run of runs) {
        const hasInkBounds =
          !run.vertical &&
          Number.isFinite(run.inkTop) &&
          Number.isFinite(run.inkBottom) &&
          run.inkBottom > run.inkTop;
        const runTop = Number(run.top) + (hasInkBounds ? run.inkTop : 0);
        const runHeight = hasInkBounds
          ? run.inkBottom - run.inkTop
          : Number(run.height);
        const left = Number(layer.left) + Number(run.left);
        const top = Number(layer.top) + runTop;
        const rect = computeTextRect({
          canvasRect,
          windowWidth,
          windowHeight,
          layers: [{ ...run, left, top, height: runHeight }],
        });
        if (!rect || !run.text) continue;
        // Preserve the original start if a glyph is partly outside the game
        // window. Clamping the origin would shift every remaining glyph.
        const scaleX = canvasRect.width / windowWidth;
        const scaleY = canvasRect.height / windowHeight;
        entries.push({
          text: run.text,
          rect: {
            left: canvasRect.left + left * scaleX,
            top: canvasRect.top + top * scaleY,
            width: Number(run.width) * scaleX,
            height: runHeight * scaleY,
          },
          style: {
            ...buildTextStyle({
              layers: [
                {
                  ...run,
                  align: -1,
                  lineSize: hasInkBounds ? runHeight : run.fontSize,
                },
              ],
              scale: scaleY,
            }),
            fontStyle: run.italic ? "italic" : "normal",
            whiteSpace: "pre",
            overflowWrap: "normal",
          },
          nativeLine: true,
          ...(hasInkBounds ? { inkBounds: true } : {}),
        });
      }
      continue;
    }
    const rect = computeTextRect({
      canvasRect,
      windowWidth,
      windowHeight,
      layers: [layer],
    });
    if (rect)
      entries.push({
        text: layer.text,
        rect,
        style: buildTextStyle({ layers: [layer], scale: rect.scale }),
        ...(layer.inkBounds === true ? { inkBounds: true } : {}),
      });
  }
  return entries;
}

// Compute the div's computed style from the first text-bearing layer (the
// engine draws one face per layer; the overlay is a single selectable
// surface, so the leading layer's face represents the block).
export function buildTextStyle({ layers, scale }) {
  const layer = Array.isArray(layers) ? layers[0] : null;
  if (!layer) return null;
  const s = Number(scale) > 0 ? Number(scale) : 1;
  const fontSize =
    Number(layer.fontSize) > 0 ? Number(layer.fontSize) * s : null;
  // Engine advances one line by lineSize plus the inter-line spacing.
  const lineSize =
    Number(layer.lineSize) > 0 ? Number(layer.lineSize) * s : null;
  const lineSpacing = (Number(layer.lineSpacing) || 0) * s;
  const line = lineSize !== null ? lineSize + lineSpacing : null;
  const pitch = Number(layer.pitch) || 0;
  const margins = {
    top: (Number(layer.marginT) || 0) * s,
    right: (Number(layer.marginR) || 0) * s,
    bottom: (Number(layer.marginB) || 0) * s,
    left: (Number(layer.marginL) || 0) * s,
  };
  return {
    fontFamily: fontFamilyWithEmoji(
      typeof layer.fontFace === "string" ? layer.fontFace.trim() : "",
    ),
    fontSize: fontSize ? `${fontSize}px` : "17px",
    lineHeight: line !== null ? `${line}px` : "1.5",
    letterSpacing: `${pitch * s}px`,
    fontWeight: layer.bold ? "700" : "400",
    color: hexColor(layer.chColor),
    textAlign: textAlignFor(layer.align),
    writingMode: layer.vertical ? "vertical-rl" : "horizontal-tb",
    padding: `${margins.top}px ${margins.right}px ${margins.bottom}px ${margins.left}px`,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    boxSizing: "border-box",
  };
}
