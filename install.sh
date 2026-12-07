#!/usr/bin/env bash
set -euo pipefail

# Herdr Canvas one-liner installer (mod + CLI + agent skills + layout wiring).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/mateusfl/herdr-canvas/main/install.sh | bash
#   ./install.sh              # copy files into ~/.config/herdr-app and ~/.agents
#   ./install.sh --link       # symlink directly to this checkout (dev mode)
#   ./install.sh --no-layout  # skip cloning/patching layout, tabs, and pane mods

REPO_URL="${HERDR_CANVAS_REPO:-https://github.com/mateusfl/herdr-canvas.git}"
INSTALL_CACHE="${HERDR_CANVAS_HOME:-$HOME/.local/share/herdr-canvas}"
HERDR_APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
BIN_DIR="${HERDR_CANVAS_BIN_DIR:-$HOME/.local/bin}"
AGENTS_SKILLS_DIR="${HERDR_CANVAS_SKILLS_DIR:-$HOME/.agents/skills}"
LINK_MODE=0
SKIP_LAYOUT=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --link) LINK_MODE=1; shift ;;
    --no-layout) SKIP_LAYOUT=1; shift ;;
    --app-home) HERDR_APP_HOME="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    -h|--help)
      sed -n '3,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m  ✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m  !\033[0m %s\n' "$*"; }

command -v python3 >/dev/null 2>&1 || { echo "Error: python3 is required." >&2; exit 1; }

# Resolve source root: use local checkout when run from repo, else clone/pull.
SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

if [[ -n "$SCRIPT_DIR" && -f "$SCRIPT_DIR/mod/main.js" && -f "$SCRIPT_DIR/skills/herdr-canvas/scripts/canvas_cli.py" ]]; then
  SRC_DIR="$SCRIPT_DIR"
else
  command -v git >/dev/null 2>&1 || { echo "Error: git is required for remote install." >&2; exit 1; }
  info "Fetching herdr-canvas from $REPO_URL"
  mkdir -p "$(dirname "$INSTALL_CACHE")"
  if [[ -d "$INSTALL_CACHE/.git" ]]; then
    git -C "$INSTALL_CACHE" pull --ff-only
  else
    git clone --depth 1 "$REPO_URL" "$INSTALL_CACHE"
  fi
  SRC_DIR="$INSTALL_CACHE"
fi

info "Installing Herdr Canvas mod -> $HERDR_APP_HOME/mods/canvas"
mkdir -p "$HERDR_APP_HOME/mods"
TARGET_MOD="$HERDR_APP_HOME/mods/canvas"

# Always install mod into a real directory so Herdr's inotify hot-reload triggers reliably.
if [[ -L "$TARGET_MOD" ]]; then
  rm "$TARGET_MOD"
fi
mkdir -p "$TARGET_MOD"
cp "$SRC_DIR"/mod/*.js "$SRC_DIR"/mod/*.py "$SRC_DIR"/mod/*.svg "$SRC_DIR/mod/mod.json" "$SRC_DIR/mod/jsconfig.json" "$TARGET_MOD/"
chmod +x "$TARGET_MOD/canvas_images.py"
if [[ -f "$HERDR_APP_HOME/gpui-kit.d.ts" && ! -e "$TARGET_MOD/gpui-kit.d.ts" ]]; then
  cp "$HERDR_APP_HOME/gpui-kit.d.ts" "$TARGET_MOD/gpui-kit.d.ts"
fi
ok "Installed mod files into $TARGET_MOD"

info "Installing herdr-canvas CLI and Agent Skills"
mkdir -p "$AGENTS_SKILLS_DIR" "$BIN_DIR"

SKILL_SLUGS=()
if [[ -f "$SRC_DIR/skills/herdr-canvas/SKILL.md" ]]; then
  SKILL_SLUGS+=("herdr-canvas")
fi
for skill_dir in "$SRC_DIR"/skills/*; do
  [[ -d "$skill_dir" && -f "$skill_dir/SKILL.md" ]] || continue
  slug="$(basename "$skill_dir")"
  [[ "$slug" == "herdr-canvas" ]] && continue
  SKILL_SLUGS+=("$slug")
done

if [[ "${#SKILL_SLUGS[@]}" -eq 0 ]]; then
  echo "Error: no skills found under $SRC_DIR/skills." >&2
  exit 1
fi

for slug in "${SKILL_SLUGS[@]}"; do
  skill_src="$SRC_DIR/skills/$slug"
  target_skill="$AGENTS_SKILLS_DIR/$slug"

  if [[ -L "$target_skill" ]]; then
    rm "$target_skill"
  elif [[ -e "$target_skill" ]]; then
    rm -rf "$target_skill"
  fi

  if [[ "$LINK_MODE" -eq 1 ]]; then
    ln -s "$skill_src" "$target_skill"
    ok "Symlinked skill '$slug' -> $skill_src"
  else
    cp -R "$skill_src" "$target_skill"
    find "$target_skill" -name "__pycache__" -type d -exec rm -rf {} + 2>/dev/null || true
    find "$target_skill" -name "*.py[cod]" -type f -delete 2>/dev/null || true
    ok "Installed skill '$slug' into $target_skill"
  fi
done

PRIMARY_SKILL="$AGENTS_SKILLS_DIR/herdr-canvas"
chmod +x "$PRIMARY_SKILL/scripts/canvas_cli.py"
ln -sfn "$PRIMARY_SKILL/scripts/canvas_cli.py" "$BIN_DIR/herdr-canvas"
ok "Linked CLI -> $BIN_DIR/herdr-canvas"

# Link all bundled skills into installed agent roots (~/.claude, ~/.codex, ~/.gemini) if present.
for agent_root in "$HOME/.claude" "$HOME/.codex" "$HOME/.gemini"; do
  if [[ -d "$agent_root" ]]; then
    mkdir -p "$agent_root/skills"
    for slug in "${SKILL_SLUGS[@]}"; do
      link_path="$agent_root/skills/$slug"
      if [[ -L "$link_path" ]]; then
        rm "$link_path"
      elif [[ -e "$link_path" ]]; then
        rm -rf "$link_path"
      fi
      ln -s "$AGENTS_SKILLS_DIR/$slug" "$link_path"
    done
    ok "Linked ${#SKILL_SLUGS[@]} skills in $agent_root/skills (${SKILL_SLUGS[*]})"
  fi
done

if [[ "$SKIP_LAYOUT" -eq 0 ]]; then
  info "Configuring Herdr layout & top-bar button (non-destructive clone)"
  python3 - "$HERDR_APP_HOME" <<'PYEOF'
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

app_home = Path(sys.argv[1])
layouts_dir = app_home / "layouts"
mods_dir = app_home / "mods"
shared_path = app_home / "shared.json"

if not layouts_dir.is_dir():
    print("  ! Herdr layouts directory not found yet — open Herdr once and re-run install.sh.")
    raise SystemExit(0)

active_layout = "main"
if shared_path.is_file():
    try:
        sh = json.loads(shared_path.read_text(encoding="utf-8"))
        if isinstance(sh.get("layout"), str) and (layouts_dir / f"{sh['layout']}.json").is_file():
            active_layout = sh["layout"]
    except Exception:
        pass

layout_file = layouts_dir / f"{active_layout}.json"
if not layout_file.is_file():
    layout_file = layouts_dir / "main.json"
    active_layout = "main"

if not layout_file.is_file():
    print("  ! No base layout found in ~/.config/herdr-app/layouts; skipping layout wiring.")
    raise SystemExit(0)

def has_canvas_mod(node) -> bool:
    if isinstance(node, dict):
        if node.get("content", {}).get("mod") == "canvas":
            return True
        for child in node.get("children") or []:
            if has_canvas_mod(child):
                return True
    return False

layout_data = json.loads(layout_file.read_text(encoding="utf-8"))
if has_canvas_mod(layout_data):
    print(f"  ✓ Active layout '{active_layout}' already includes the Canvas panel (left untouched).")
    raise SystemExit(0)

# 1. Clone shipped `tabs` -> `tabs-canvas` and add Canvas panel button.
base_tabs = mods_dir / "tabs"
tabs_canvas = mods_dir / "tabs-canvas"
if base_tabs.is_dir():
    shutil.copytree(base_tabs, tabs_canvas, dirs_exist_ok=True)
    tabs_js_path = tabs_canvas / "main.js"
    if tabs_js_path.is_file():
        js = tabs_js_path.read_text(encoding="utf-8")
        js = js.replace("mods/tabs/", "mods/tabs-canvas/")
        if 'panelButton("canvas"' not in js:
            js = re.sub(
                r'const enabled = shared\("workspace\.panels"\) \?\? \["files", "changes"\];',
                'const enabled = [...new Set([...(shared("workspace.panels") ?? ["files", "changes"]), "canvas"])];',
                js,
                count=1,
            )
            js = re.sub(
                r'(\.when\(enabled\.includes\("changes"\),[^\n]+\))',
                r'\1\n      .when(enabled.includes("canvas"), el => el.child(panelButton("canvas", "Canvas", "mods/canvas/canvas.svg")))',
                js,
                count=1,
            )
        tabs_js_path.write_text(js, encoding="utf-8")
    print("  ✓ Created cloned tabs mod -> mods/tabs-canvas")

# 2. Clone shipped `pane` -> `pane-canvas` with Canvas right-drag drop highlight.
base_pane = mods_dir / "pane"
pane_canvas = mods_dir / "pane-canvas"
if base_pane.is_dir():
    shutil.copytree(base_pane, pane_canvas, dirs_exist_ok=True)
    pane_js_path = pane_canvas / "main.js"
    if pane_js_path.is_file():
        js = pane_js_path.read_text(encoding="utf-8")
        js = js.replace("mods/pane/", "mods/pane-canvas/")
        if "herdr.canvas.drag.v1" not in js:
            js = js.replace(
                'import { panes, props, run, theme, home, layout } from "herdr";',
                'import { panes, props, run, theme, home, layout } from "herdr";\n\nconst DRAG_SYM = Symbol.for("herdr.canvas.drag.v1");',
                1,
            )
            js = js.replace(
                "init() { this.hovered = false; }",
                "init() { this.hovered = false; this.dropTarget = false; this.dropCode = null; }",
                1,
            )
            js = js.replace(
                '.bg(t.background)',
                '.bg(globalThis[DRAG_SYM]?.active && globalThis[DRAG_SYM]?.targetPane === pane ? t.selected : t.background)',
                1,
            )
            js = js.replace(
                '.border_color(t.border)',
                '.border_color(globalThis[DRAG_SYM]?.active && globalThis[DRAG_SYM]?.targetPane === pane ? t.accent : t.border)',
                1,
            )
            hook = """      .on_window_mouse_move((e, cx) => {
        const d = globalThis[DRAG_SYM];
        if (!d?.pending && !d?.active) {
          if (this.dropTarget) { this.dropTarget = false; this.dropCode = null; cx.notify(); }
          return;
        }
        const cur = this.me();
        if (cur?.terminal && e.bounds) {
          const lbl = cur.name || ((cur.program?.agent || cur.program?.shell) && cur.program.name) || cur.title || cur.terminal;
          d.paneBounds.set(cur.pane, { x: e.bounds.x, y: e.bounds.y, width: e.bounds.width, height: e.bounds.height, pane: cur.pane, terminal: cur.terminal, tab: cur.tab, label: lbl });
        }
        if (!d.active) return;
        const matched = Boolean(cur && d.targetPane === cur.pane);
        const tag = d.kind === "skill" ? "skill" : d.code;
        if (matched !== this.dropTarget || (matched && this.dropCode !== tag)) {
          this.dropTarget = matched; this.dropCode = tag; cx.notify();
        }
      })
      .on_window_mouse_up("right", (_e, cx) => { if (this.dropTarget) { this.dropTarget = false; this.dropCode = null; cx.notify(); } })
      .on_window_mouse_up("left", (_e, cx) => { if (this.dropTarget) { this.dropTarget = false; this.dropCode = null; cx.notify(); } })
      .on_click(() => run("pane.focus", { pane }))"""
            js = js.replace('      .on_click(() => run("pane.focus", { pane }))', hook, 1)
        pane_js_path.write_text(js, encoding="utf-8")
    print("  ✓ Created cloned pane mod -> mods/pane-canvas")

# 3. Create cloned layout `main-canvas.json` (or `<active>-canvas.json`).
target_layout_name = f"{active_layout}-canvas" if not active_layout.endswith("-canvas") else active_layout
target_layout_file = layouts_dir / f"{target_layout_name}.json"

def patch_layout(node) -> None:
    if not isinstance(node, dict):
        return
    if node.get("id") == "panel-body" and isinstance(node.get("children"), list):
        if not any(ch.get("id") == "canvas" for ch in node["children"] if isinstance(ch, dict)):
            node["children"].append({"id": "canvas", "type": "block", "content": {"mod": "canvas"}})
    content = node.get("content")
    if isinstance(content, dict):
        if content.get("mod") == "tabs" and tabs_canvas.is_dir():
            content["mod"] = "tabs-canvas"
        pane_cfg = content.get("pane")
        if isinstance(pane_cfg, dict):
            hdr = pane_cfg.get("header")
            if isinstance(hdr, dict) and isinstance(hdr.get("content"), dict):
                if hdr["content"].get("mod") == "pane" and pane_canvas.is_dir():
                    hdr["content"]["mod"] = "pane-canvas"
    for child in node.get("children") or []:
        patch_layout(child)

patch_layout(layout_data)
if "cloned_from" not in layout_data:
    layout_data["cloned_from"] = {"name": active_layout}

target_layout_file.write_text(json.dumps(layout_data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
print(f"  ✓ Created layout -> layouts/{target_layout_name}.json")

# 4. Activate the new layout if Herdr is running (else update view.json).
activated = False
if shutil.which("herdr-app") and (app_home / "herdr-app.sock").exists():
    env = {**os.environ, "HERDR_APP_HOME": str(app_home)}
    res = subprocess.run(
        ["herdr-app", "do", "layout.use", json.dumps({"name": target_layout_name})],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    if res.returncode == 0:
        activated = True
        print(f"  ✓ Switched running Herdr to layout '{target_layout_name}'")

if not activated:
    try:
        sh = json.loads(shared_path.read_text(encoding="utf-8")) if shared_path.is_file() else {}
        if not isinstance(sh, dict):
            sh = {}
        sh["layout"] = target_layout_name
        shared_path.write_text(json.dumps(sh, ensure_ascii=False), encoding="utf-8")
        print(f"  ✓ Set default layout to '{target_layout_name}' in shared.json")
    except Exception:
        print(f"  ! Select layout '{target_layout_name}' in Herdr's command palette (Ctrl+Shift+P).")
PYEOF
fi

if command -v herdr-app >/dev/null 2>&1; then
  info "Running herdr-app checks"
  herdr-app check "$TARGET_MOD"
  if [[ -d "$HERDR_APP_HOME/mods/tabs-canvas" ]]; then
    herdr-app check "$HERDR_APP_HOME/mods/tabs-canvas"
  fi
  if [[ -d "$HERDR_APP_HOME/mods/pane-canvas" ]]; then
    herdr-app check "$HERDR_APP_HOME/mods/pane-canvas"
  fi
fi

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) warn "$BIN_DIR is not on your PATH yet. Add: export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac

echo ""
ok "Herdr Canvas installed! Click 'Canvas' in Herdr's top-right bar to open it."
