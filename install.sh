#!/usr/bin/env bash
set -euo pipefail

# Herdr Canvas one-liner installer (mod + CLI + agent skills + layout wiring).
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/mateusfl/herdr-canvas/main/install.sh | bash
#   ./install.sh              # copy files into ~/.config/herdr-app and ~/.agents
#   ./install.sh --link       # symlink directly to this checkout (dev mode)
#   ./install.sh --no-layout  # skip cloning/patching layout, tabs, and pane mods
#   ./install.sh --headless   # install only the CLI and skills
#   ./install.sh --desktop    # install the graphical integration
#   ./install.sh --mod-name NAME --no-layout # install under a custom mod name

REPO_URL="${HERDR_CANVAS_REPO:-https://github.com/mateusfl/herdr-canvas.git}"
INSTALL_CACHE="${HERDR_CANVAS_HOME:-$HOME/.local/share/herdr-canvas}"
HERDR_APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
BIN_DIR="${HERDR_CANVAS_BIN_DIR:-$HOME/.local/bin}"
AGENTS_SKILLS_DIR="${HERDR_CANVAS_SKILLS_DIR:-$HOME/.agents/skills}"
LINK_MODE=0
SKIP_LAYOUT=0
INSTALL_MODE=auto
MOD_NAME=canvas

while [[ $# -gt 0 ]]; do
  case "$1" in
    --link) LINK_MODE=1; shift ;;
    --no-layout) SKIP_LAYOUT=1; shift ;;
    --headless) INSTALL_MODE=headless; shift ;;
    --desktop) INSTALL_MODE=desktop; shift ;;
    --mod-name) MOD_NAME="${2:?--mod-name requires a name}"; shift 2 ;;
    --app-home) HERDR_APP_HOME="$2"; shift 2 ;;
    --bin-dir) BIN_DIR="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    -h|--help)
      sed -n '3,14p' "$0"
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
[[ "$MOD_NAME" =~ ^[a-zA-Z0-9_-]+$ ]] || { echo "Error: invalid mod name: $MOD_NAME" >&2; exit 1; }

# A desktop install can be upgraded with its window closed. A server with hc
# but no herdr-app is headless even when the shell exports a display; a remote
# shell can also have herdr-app installed without an active graphical session.
# On macOS (Darwin), local shells do not export DISPLAY/WAYLAND_DISPLAY, so
# treat local macOS sessions as desktop unless running over SSH without a socket.
if [[ "$INSTALL_MODE" == auto ]]; then
  if command -v hc >/dev/null 2>&1; then
    if ! command -v herdr-app >/dev/null 2>&1; then
      INSTALL_MODE=headless
    elif [[ "$(uname -s)" == Darwin ]]; then
      if [[ -n "${SSH_CONNECTION:-}${SSH_TTY:-}" && ! -S "$HERDR_APP_HOME/herdr-app.sock" ]]; then
        INSTALL_MODE=headless
      else
        INSTALL_MODE=desktop
      fi
    elif [[ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" && ! -S "$HERDR_APP_HOME/herdr-app.sock" ]]; then
      INSTALL_MODE=headless
    else
      INSTALL_MODE=desktop
    fi
  else
    INSTALL_MODE=desktop
  fi
fi
if [[ "$MOD_NAME" != canvas && "$SKIP_LAYOUT" -eq 0 && "$INSTALL_MODE" != headless ]]; then
  echo "Error: --mod-name requires --no-layout; update the layout to use the selected mod." >&2
  exit 1
fi
info "Installation mode: $INSTALL_MODE (override with --headless or --desktop)"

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

if [[ "$INSTALL_MODE" == desktop ]]; then
info "Installing Herdr Canvas mod -> $HERDR_APP_HOME/mods/$MOD_NAME"
mkdir -p "$HERDR_APP_HOME/mods"
TARGET_MOD="$HERDR_APP_HOME/mods/$MOD_NAME"

# Always install mod into a real directory so Herdr's inotify hot-reload triggers reliably.
if [[ -L "$TARGET_MOD" ]]; then
  rm "$TARGET_MOD"
fi
mkdir -p "$TARGET_MOD"
cp "$SRC_DIR"/mod/*.js "$SRC_DIR"/mod/*.py "$SRC_DIR"/mod/*.sh "$SRC_DIR"/mod/*.applescript \
  "$SRC_DIR"/mod/*.svg "$SRC_DIR/mod/mod.json" "$SRC_DIR/mod/jsconfig.json" "$TARGET_MOD/"
cp "$SRC_DIR/skills/herdr-canvas/scripts/canvas_discovery.py" "$TARGET_MOD/"
if [[ "$MOD_NAME" != canvas ]]; then
  python3 "$SRC_DIR/scripts/rename_mod.py" "$TARGET_MOD" "$MOD_NAME"
fi
chmod +x "$TARGET_MOD/canvas_images.py"
if [[ -f "$HERDR_APP_HOME/gpui-kit.d.ts" && ! -e "$TARGET_MOD/gpui-kit.d.ts" ]]; then
  cp "$HERDR_APP_HOME/gpui-kit.d.ts" "$TARGET_MOD/gpui-kit.d.ts"
fi
ok "Installed mod files into $TARGET_MOD"
fi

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
    if [[ "$slug" == "herdr-canvas" ]]; then
      mkdir -p "$target_skill/scripts"
      cp "$SRC_DIR/mod/canvas_images.py" "$SRC_DIR/mod/canvas_clipboard.applescript" "$target_skill/scripts/"
      chmod +x "$target_skill/scripts/canvas_images.py"
    fi
    find "$target_skill" -name "__pycache__" -type d -exec rm -rf {} + 2>/dev/null || true
    find "$target_skill" -name "*.py[cod]" -type f -delete 2>/dev/null || true
    ok "Installed skill '$slug' into $target_skill"
  fi
done

PRIMARY_SKILL="$AGENTS_SKILLS_DIR/herdr-canvas"
chmod +x "$PRIMARY_SKILL/scripts/canvas_cli.py"
ln -sfn "$PRIMARY_SKILL/scripts/canvas_cli.py" "$BIN_DIR/herdr-canvas"
ok "Linked CLI -> $BIN_DIR/herdr-canvas"

# The graphical client may run on a different machine whose core has a
# different PATH. Record the actual CLI path even for custom skill/bin roots.
python3 "$PRIMARY_SKILL/scripts/canvas_discovery.py" --register "$PRIMARY_SKILL/scripts/canvas_cli.py"
ok "Registered CLI location for remote discovery"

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

if [[ "$INSTALL_MODE" == desktop && "$SKIP_LAYOUT" -eq 0 ]]; then
  info "Configuring Herdr layout & top-bar button (non-destructive clone)"
  python3 "$SRC_DIR/scripts/configure_layout.py" "$HERDR_APP_HOME"
fi

if [[ "$INSTALL_MODE" == desktop ]] && command -v herdr-app >/dev/null 2>&1; then
  info "Running herdr-app checks"
  herdr-app check "$TARGET_MOD"
  for tabs_mod in tabs-canvas sheet-tabs-canvas; do
    if [[ -d "$HERDR_APP_HOME/mods/$tabs_mod" ]]; then
      herdr-app check "$HERDR_APP_HOME/mods/$tabs_mod"
    fi
  done
  if [[ -d "$HERDR_APP_HOME/mods/pane-canvas" ]]; then
    herdr-app check "$HERDR_APP_HOME/mods/pane-canvas"
  fi
fi

case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) warn "$BIN_DIR is not on your PATH yet. Add: export PATH=\"$BIN_DIR:\$PATH\"" ;;
esac

echo ""
if [[ "$INSTALL_MODE" == headless ]]; then
  ok "Herdr Canvas headless CLI and skills installed."
elif [[ "$MOD_NAME" != canvas ]]; then
  ok "Herdr Canvas installed as '$MOD_NAME'. Configure your layout to use this mod."
else
  ok "Herdr Canvas installed! Click 'Canvas' in Herdr's top-right bar to open it."
fi
