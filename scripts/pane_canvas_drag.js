// Installed beside the cloned pane header by configure_layout.py.
const DRAG_SYM = Symbol.for("herdr.canvas.drag.v1");

export function isCanvasDropTarget(pane) {
  const drag = globalThis[DRAG_SYM];
  return Boolean(drag?.active && drag.targetPane === pane);
}

function clearDropTarget(view, cx) {
  if (!view.dropTarget) return;
  view.dropTarget = false;
  view.dropCode = null;
  cx.notify();
}

export function trackCanvasDrag(header, view) {
  return header
    .on_window_mouse_move((event, cx) => {
      const drag = globalThis[DRAG_SYM];
      if (!drag?.pending && !drag?.active) {
        clearDropTarget(view, cx);
        return;
      }

      const pane = view.me();
      if (pane?.terminal && event.bounds) {
        const { x, y, width, height } = event.bounds;
        const program = pane.program;
        const label = pane.name || ((program?.agent || program?.shell) && program.name)
          || pane.title || pane.terminal;
        drag.paneBounds.set(pane.pane, {
          x, y, width, height, pane: pane.pane, terminal: pane.terminal, tab: pane.tab, label,
        });
      }
      if (!drag.active) return;

      const matched = Boolean(pane && isCanvasDropTarget(pane.pane));
      const tag = drag.kind === "skill" ? "skill" : drag.code;
      if (matched !== Boolean(view.dropTarget) || (matched && view.dropCode !== tag)) {
        view.dropTarget = matched;
        view.dropCode = tag;
        cx.notify();
      }
    })
    .on_window_mouse_up("right", (_event, cx) => clearDropTarget(view, cx))
    .on_window_mouse_up("left", (_event, cx) => clearDropTarget(view, cx));
}
