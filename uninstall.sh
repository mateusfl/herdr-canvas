#!/usr/bin/env bash
set -euo pipefail

HERDR_APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
BIN_DIR="${HERDR_CANVAS_BIN_DIR:-$HOME/.local/bin}"
AGENTS_SKILLS_DIR="${HERDR_CANVAS_SKILLS_DIR:-$HOME/.agents/skills}"

SKILL_SLUGS=("herdr-canvas" "ui-visual-parity" "backend-architecture-discipline")
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [[ -d "$SCRIPT_DIR/skills" ]]; then
    for skill_dir in "$SCRIPT_DIR"/skills/*; do
      [[ -d "$skill_dir" && -f "$skill_dir/SKILL.md" ]] || continue
      slug="$(basename "$skill_dir")"
      seen=0
      for existing in "${SKILL_SLUGS[@]}"; do
        [[ "$existing" == "$slug" ]] && seen=1 && break
      done
      [[ "$seen" -eq 0 ]] && SKILL_SLUGS+=("$slug")
    done
  fi
fi

echo "==> Removing Herdr Canvas mod, CLI, and skill links (board data in data/canvas/ is preserved)"

rm -rf "$HERDR_APP_HOME/mods/canvas" "$HERDR_APP_HOME/mods/tabs-canvas" "$HERDR_APP_HOME/mods/pane-canvas"
rm -f "$HERDR_APP_HOME/layouts/main-canvas.json"
rm -f "$BIN_DIR/herdr-canvas"

for slug in "${SKILL_SLUGS[@]}"; do
  rm -rf "$AGENTS_SKILLS_DIR/$slug"
  for agent_root in "$HOME/.claude" "$HOME/.codex" "$HOME/.gemini"; do
    rm -f "$agent_root/skills/$slug"
  done
done

if command -v herdr-app >/dev/null 2>&1; then
  herdr-app do layout.use '{"name":"main"}' >/dev/null 2>&1 || true
fi

echo "  ✓ Uninstalled. Your saved boards/cards remain in $HERDR_APP_HOME/data/canvas/"
