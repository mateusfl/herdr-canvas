#!/usr/bin/env python3
"""CLI helper for AI agents to manage Herdr Canvas cards and dependency edges per space."""

import argparse
import base64
import copy
import hashlib
try:
    import fcntl
except ImportError:  # Windows
    fcntl = None
    import msvcrt
import json
import math
import os
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import unicodedata
from collections import deque
from datetime import datetime, timezone
from pathlib import Path

APP_HOME = Path(os.environ.get("HERDR_APP_HOME") or (Path.home() / ".config" / "herdr-app"))
BOARDS_DIR = APP_HOME / "data" / "canvas" / "boards"
CARDS_DIR = APP_HOME / "data" / "canvas" / "cards"

CARD_WIDTH = 264
GRID_SNAP = 8
GAP_X = 28
GAP_Y = 28
DAG_GAP_X = 76
DAG_GAP_Y = 32
COMPONENT_GAP_Y = 56
FRAME_PAD_X = 24
FRAME_PAD_TOP = 44
FRAME_PAD_BOTTOM = 22
FRAME_MACRO_GAP_X = 96
FRAME_MACRO_GAP_Y = 64
LOOP_HEADROOM = 96
VALID_TYPES = ("idea", "feature", "fix", "task", "check")
VALID_STATUSES = ("todo", "doing", "done")
VALID_PRIORITIES = ("low", "med", "high")
VALID_FRAME_COLORS = ("accent", "ansi4", "ansi2", "ansi5", "ansi6", "ansi1")
FRAME_COLOR_ALIASES = {
    "accent": "accent",
    "blue": "ansi4",
    "azul": "ansi4",
    "ansi4": "ansi4",
    "green": "ansi2",
    "verde": "ansi2",
    "ansi2": "ansi2",
    "purple": "ansi5",
    "violet": "ansi5",
    "roxo": "ansi5",
    "ansi5": "ansi5",
    "cyan": "ansi6",
    "ciano": "ansi6",
    "ansi6": "ansi6",
    "red": "ansi1",
    "vermelho": "ansi1",
    "ansi1": "ansi1",
}
DEFAULT_LOOP_MAX = 5


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def snap(value: float) -> int:
    return int(round(value / GRID_SNAP) * GRID_SNAP)


def slugify(text: str, fallback: str = "space") -> str:
    norm = unicodedata.normalize("NFD", str(text or "")).encode("ascii", "ignore").decode("ascii")
    clean = re.sub(r"[^a-z0-9]+", "-", norm.lower()).strip("-")[:32]
    return clean or fallback


def space_key(space_id: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "_", str(space_id or "default"))


def display_path(path: Path) -> str:
    home = str(Path.home())
    s = str(path)
    return "~" + s[len(home):] if s.startswith(home + "/") else s


def atomic_write_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(path.parent), prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def list_herdr_spaces() -> list[dict]:
    try:
        proc = subprocess.run(
            ["herdr-app", "ls"],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            data = json.loads(proc.stdout)
            if isinstance(data.get("spaces"), list):
                return data["spaces"]
    except Exception:
        pass

    active_id = None
    view_path = APP_HOME / "view.json"
    if view_path.exists():
        try:
            active_id = json.loads(view_path.read_text(encoding="utf-8")).get("active")
        except Exception:
            pass
    out = []
    if BOARDS_DIR.exists():
        for file in sorted(BOARDS_DIR.glob("*.json")):
            try:
                b = json.loads(file.read_text(encoding="utf-8"))
                sid = b.get("spaceId") or file.stem
                out.append(
                    {
                        "id": sid,
                        "name": b.get("spaceName") or sid,
                        "folder": "",
                        "active": sid == active_id,
                    }
                )
            except Exception:
                continue
    return out


def resolve_space(selector: str | None) -> dict:
    spaces = list_herdr_spaces()
    if selector:
        sel = selector.strip()
        for sp in spaces:
            if sp.get("id") == sel:
                return sp
        for sp in spaces:
            if (sp.get("name") or "").lower() == sel.lower():
                return sp
        for sp in spaces:
            if sel.lower() in (sp.get("name") or "").lower():
                return sp
        if sel.startswith("sp"):
            return {"id": sel, "name": sel, "folder": "", "active": False}
        raise SystemExit(f"Space not found: {selector!r}. Run 'herdr-canvas spaces' to list available spaces.")

    cwd = os.path.realpath(os.getcwd())
    home = os.path.realpath(str(Path.home()))
    best = None
    best_len = -1
    for sp in spaces:
        folder = sp.get("folder") or ""
        if not folder:
            continue
        rfolder = os.path.realpath(folder)
        if rfolder == home:
            continue
        if cwd == rfolder or cwd.startswith(rfolder + os.sep):
            if len(rfolder) > best_len:
                best = sp
                best_len = len(rfolder)
    if best is not None:
        return best

    for sp in spaces:
        if sp.get("active"):
            return sp
    if spaces:
        return spaces[0]
    raise SystemExit("No Herdr spaces found. Pass --space <id> explicitly.")


def board_path(space_id: str) -> Path:
    return BOARDS_DIR / f"{space_key(space_id)}.json"


def default_board(space: dict) -> dict:
    sid = space["id"]
    name = space.get("name") or "Space"
    return {
        "version": 1,
        "spaceId": sid,
        "spaceName": name,
        "spaceSlug": f"{slugify(name, 'space')}-{space_key(sid)[-4:]}",
        "nextNum": 1,
        "pan": {"x": 0, "y": 0},
        "zoom": 1,
        "autoFlow": False,
        "cards": [],
        "edges": [],
        "frames": [],
    }


def load_board(space: dict) -> dict:
    path = board_path(space["id"])
    base = default_board(space)
    if not path.exists():
        return base
    data = json.loads(path.read_text(encoding="utf-8"))
    board = {
        **base,
        **data,
        "spaceId": space["id"],
        "spaceName": space.get("name") or data.get("spaceName") or "Space",
        "pan": {
            "x": int(data.get("pan", {}).get("x", 0) or 0),
            "y": int(data.get("pan", {}).get("y", 0) or 0),
        },
        "zoom": float(data.get("zoom", 1) or 1),
        "autoFlow": bool(data.get("autoFlow", False)),
        "cards": data.get("cards") if isinstance(data.get("cards"), list) else [],
        "edges": data.get("edges") if isinstance(data.get("edges"), list) else [],
        "frames": data.get("frames") if isinstance(data.get("frames"), list) else [],
    }
    if not board.get("spaceSlug"):
        board["spaceSlug"] = base["spaceSlug"]
    return board


def card_md_path(board: dict, card: dict) -> Path:
    return CARDS_DIR / board["spaceSlug"] / f"{card['code']}.md"


def is_loop_edge(edge: dict) -> bool:
    return edge.get("kind") == "loop"


def dep_edges(board: dict) -> list[dict]:
    return [e for e in board["edges"] if not is_loop_edge(e)]


def loop_edges(board: dict) -> list[dict]:
    return [e for e in board["edges"] if is_loop_edge(e)]


def board_frames(board: dict) -> list[dict]:
    if not isinstance(board.get("frames"), list):
        board["frames"] = []
    return board["frames"]


def resolve_frame_color(raw: str | None, fallback: str | None = None) -> str:
    if not raw:
        return fallback or VALID_FRAME_COLORS[0]
    key = FRAME_COLOR_ALIASES.get(str(raw).strip().lower())
    if not key:
        opts = ", ".join(("accent", "blue", "green", "purple", "cyan", "red"))
        raise SystemExit(f"Invalid frame color: {raw!r}. Use one of: {opts} (or ansi1..ansi6).")
    return key


def card_frame(board: dict, card_id: str) -> dict | None:
    for f in board_frames(board):
        if isinstance(f, dict) and card_id in (f.get("cardIds") or []):
            return {"id": f.get("id"), "title": f.get("title"), "colorKey": f.get("colorKey")}
    return None


def release_cards_from_frames(board: dict, card_ids: set[str], keep_frame_id: str | None = None) -> None:
    frames = board_frames(board)
    kept = []
    for frame in frames:
        if not isinstance(frame, dict):
            continue
        if keep_frame_id and frame.get("id") == keep_frame_id:
            kept.append(frame)
            continue
        frame["cardIds"] = [cid for cid in (frame.get("cardIds") or []) if cid not in card_ids]
        if frame["cardIds"]:
            kept.append(frame)
    frames[:] = kept


def next_frame_title(board: dict) -> str:
    titles = {str(f.get("title") or "").strip() for f in board_frames(board) if isinstance(f, dict)}
    num = len(board_frames(board)) + 1
    while f"Grupo {num}" in titles:
        num += 1
    return f"Grupo {num}"


def find_frame(board: dict, selector: str) -> dict | None:
    sel = str(selector or "").strip()
    if not sel:
        return None
    frames = [f for f in board_frames(board) if isinstance(f, dict)]
    for f in frames:
        if f.get("id") == sel:
            return f
    low = sel.lower()
    exact = [f for f in frames if str(f.get("title") or "").strip().lower() == low]
    if len(exact) == 1:
        return exact[0]
    if len(exact) > 1:
        ids = ", ".join(str(f.get("id")) for f in exact)
        raise SystemExit(f"Multiple frames match title {selector!r}: {ids}. Pass the frame id explicitly.")
    partial = [f for f in frames if low in str(f.get("title") or "").strip().lower()]
    if len(partial) == 1:
        return partial[0]
    if len(partial) > 1:
        matches = ", ".join(f"{f.get('title')!r} ({f.get('id')})" for f in partial)
        raise SystemExit(f"Ambiguous frame selector {selector!r}: {matches}. Pass exact title or id.")
    return None


def serialize_frame(board: dict, frame: dict) -> dict:
    by_id = {c["id"]: c for c in board["cards"]}
    valid_ids = [cid for cid in (frame.get("cardIds") or []) if cid in by_id]
    return {
        "id": frame.get("id"),
        "title": frame.get("title") or "",
        "colorKey": frame.get("colorKey") or VALID_FRAME_COLORS[0],
        "cards": [by_id[cid]["code"] for cid in valid_ids],
        "cardIds": valid_ids,
    }


def add_card_to_named_frame(board: dict, card_id: str, title: str, color: str | None = None) -> dict:
    clean = title.strip()
    frames = board_frames(board)
    existing = next(
        (f for f in frames if isinstance(f, dict) and str(f.get("title") or "").strip().lower() == clean.lower()),
        None,
    )
    if existing:
        release_cards_from_frames(board, {card_id}, keep_frame_id=existing.get("id"))
        if card_id not in (existing.get("cardIds") or []):
            existing.setdefault("cardIds", []).append(card_id)
        if color:
            existing["colorKey"] = resolve_frame_color(color, existing.get("colorKey"))
        return existing
    release_cards_from_frames(board, {card_id})
    frames = board_frames(board)
    default_color = VALID_FRAME_COLORS[len(frames) % len(VALID_FRAME_COLORS)]
    frame = {
        "id": f"frame_{int(datetime.now(timezone.utc).timestamp() * 1000):x}_{secrets.token_hex(2)}",
        "title": clean or next_frame_title(board),
        "colorKey": resolve_frame_color(color, default_color),
        "cardIds": [card_id],
    }
    frames.append(frame)
    return frame


def next_loop_code(board: dict) -> str:
    used = {str(e.get("loopId") or "").upper() for e in loop_edges(board)}
    n = 1
    while f"L-{n:02d}" in used:
        n += 1
    return f"L-{n:02d}"


def has_dep_path(board: dict, start_id: str, target_id: str) -> bool:
    if start_id == target_id:
        return True
    adj: dict[str, list[str]] = {}
    for e in dep_edges(board):
        adj.setdefault(e.get("from"), []).append(e.get("to"))
    seen = {start_id}
    q = deque([start_id])
    while q:
        u = q.popleft()
        for v in adj.get(u, []):
            if v == target_id:
                return True
            if v not in seen:
                seen.add(v)
                q.append(v)
    return False


def compute_loop_nodes(board: dict, edge: dict) -> list[dict]:
    by_id = {c["id"]: c for c in board["cards"]}
    entry_id = edge.get("to")
    gate_id = edge.get("from")
    if entry_id not in by_id or gate_id not in by_id:
        return []
    fwd_adj: dict[str, list[str]] = {}
    rev_adj: dict[str, list[str]] = {}
    for e in dep_edges(board):
        u, v = e.get("from"), e.get("to")
        if u in by_id and v in by_id and u != v:
            fwd_adj.setdefault(u, []).append(v)
            rev_adj.setdefault(v, []).append(u)

    def walk(start: str, adj: dict[str, list[str]]) -> set[str]:
        seen = {start}
        q = deque([start])
        while q:
            cur = q.popleft()
            for nxt in adj.get(cur, []):
                if nxt not in seen:
                    seen.add(nxt)
                    q.append(nxt)
        return seen

    in_cycle = {entry_id, gate_id} | (walk(entry_id, fwd_adj) & walk(gate_id, rev_adj))
    dist = {entry_id: 0}
    q = deque([entry_id])
    while q:
        u = q.popleft()
        for v in fwd_adj.get(u, []):
            if v in in_cycle and dist.get(v, -1) < dist[u] + 1:
                dist[v] = dist[u] + 1
                q.append(v)

    def sort_key(cid: str) -> tuple[int, int, str]:
        if cid == entry_id:
            return (0, 0, "")
        if cid == gate_id:
            return (2, 0, "")
        return (1, dist.get(cid, 1), by_id[cid].get("code", ""))

    return [by_id[cid] for cid in sorted(in_cycle, key=sort_key)]


def compute_card_loops(board: dict, card_id: str) -> list[dict]:
    by_id = {c["id"]: c for c in board["cards"]}
    deps = dep_edges(board)
    out = []
    for edge in loop_edges(board):
        cycle_cards = compute_loop_nodes(board, edge)
        cycle_ids = {c["id"] for c in cycle_cards}
        if card_id not in cycle_ids:
            continue
        entry_card = by_id.get(edge.get("to"))
        gate_card = by_id.get(edge.get("from"))
        if not entry_card or not gate_card:
            continue
        role = "entry" if card_id == entry_card["id"] else ("gate" if card_id == gate_card["id"] else "step")
        nxt = [by_id[e["to"]]["code"] for e in deps if e.get("from") == card_id and e.get("to") in cycle_ids and e.get("to") in by_id]
        on_pass = [by_id[e["to"]]["code"] for e in deps if e.get("from") == gate_card["id"] and e.get("to") not in cycle_ids and e.get("to") in by_id]
        out.append({
            "id": edge.get("loopId") or "L-01",
            "edgeId": edge.get("id"),
            "role": role,
            "nodes": [c["code"] for c in cycle_cards],
            "entry": entry_card["code"],
            "gate": gate_card["code"],
            "until": str(edge.get("until") or "").strip(),
            "iteration": max(1, int(edge.get("iteration") or 1)),
            "maxIterations": max(1, int(edge.get("maxIterations") or DEFAULT_LOOP_MAX)),
            "passed": bool(edge.get("passed") or gate_card.get("status") == "done"),
            "next": nxt,
            "onPass": on_pass,
            "history": edge.get("history") if isinstance(edge.get("history"), list) else [],
        })
    return out


def card_relations(board: dict, card_id: str) -> tuple[list[str], list[str]]:
    by_id = {c["id"]: c for c in board["cards"]}
    deps = [by_id[e["from"]]["code"] for e in dep_edges(board) if e.get("to") == card_id and e.get("from") in by_id]
    blocks = [by_id[e["to"]]["code"] for e in dep_edges(board) if e.get("from") == card_id and e.get("to") in by_id]
    return deps, blocks


def render_card_md(board: dict, card: dict, space: dict) -> str:
    deps, blocks = card_relations(board, card["id"])
    images = card.get("images") if isinstance(card.get("images"), list) else []
    loops = compute_card_loops(board, card["id"])
    lines = [
        "---",
        f"id: {card['code']}",
        f"type: {card['type']}",
        f"status: {card['status']}",
        f"priority: {card.get('priority') or 'med'}",
        f"space: {space.get('name') or board.get('spaceName') or board['spaceId']}",
    ]
    if space.get("folder"):
        lines.append(f"folder: {space['folder']}")
    if card.get("archived"):
        lines.append("archived: true")
    agent = card.get("agent")
    if isinstance(agent, dict) and agent.get("terminal"):
        lines.append(f"agent: {agent['terminal']}")
    if deps:
        lines.append(f"depends_on: [{', '.join(deps)}]")
    if blocks:
        lines.append(f"blocks: [{', '.join(blocks)}]")
    if loops:
        lines.append("loops:")
        for lp in loops:
            lines.append(f"  - id: {lp['id']}")
            lines.append(f"    role: {lp['role']}")
            lines.append(f"    nodes: [{', '.join(lp['nodes'])}]")
            lines.append(f"    entry: {lp['entry']}")
            lines.append(f"    gate: {lp['gate']}")
            if lp["until"]:
                lines.append(f"    until: {json.dumps(lp['until'], ensure_ascii=False)}")
            lines.append(f"    iteration: {lp['iteration']}")
            lines.append(f"    max_iterations: {lp['maxIterations']}")
            if lp["passed"]:
                lines.append("    passed: true")
            if lp["role"] == "entry":
                lines.append(f"    reentry_from: {lp['gate']}")
                if lp["next"]:
                    lines.append(f"    next: [{', '.join(lp['next'])}]")
            elif lp["role"] == "step":
                if lp["next"]:
                    lines.append(f"    next: [{', '.join(lp['next'])}]")
            elif lp["role"] == "gate":
                lines.append(f"    on_fail: {lp['entry']}")
                lines.append(f"    on_pass: [{', '.join(lp['onPass'])}]")
    if images:
        img_list = ", ".join(str(im.get("relPath") or im.get("absPath") or "") for im in images if isinstance(im, dict))
        if img_list:
            lines.append(f"images: [{img_list}]")
    lines.append(f"updated: {card.get('updatedAt') or now_iso()}")
    lines.extend(["---", "", f"# {card.get('title') or 'Untitled'}", ""])
    body = (card.get("body") or "").rstrip()
    if body:
        lines.extend([body, ""])
    if images:
        lines.append("<!-- canvas-images -->")
        for im in images:
            if not isinstance(im, dict):
                continue
            target = im.get("absPath") or im.get("relPath") or ""
            rel = im.get("relPath") or ""
            title_suffix = f' "{rel}"' if rel and rel != target else ""
            lines.append(f"[imagem {im.get('num', 1)}]: {target}{title_suffix}")
        lines.append("")
    loops_with_history = [lp for lp in loops if lp["history"]]
    if loops_with_history:
        lines.append("<!-- canvas-loop-log -->")
        for lp in loops_with_history:
            lines.append(f"## Histórico do loop ({lp['id']})")
            for h in lp["history"]:
                stamp = str(h.get("at") or "").replace("T", " ")[:16]
                reopened = h.get("reopened") if isinstance(h.get("reopened"), list) else []
                reopened_str = f" [reabertos: {', '.join(f'#{code}' for code in reopened)}]" if reopened else ""
                reason = f": {h['reason']}" if h.get("reason") else ""
                lines.append(
                    f"- Iteração {h.get('iteration', 1)} → {h.get('nextIteration', 2)}"
                    + (f" ({stamp})" if stamp else "")
                    + reopened_str
                    + reason
                )
            lines.append("")
    return "\n".join(lines)


def save_board_and_cards(board: dict, space: dict, cards_to_sync: list[dict] | None = None) -> None:
    board["spaceName"] = space.get("name") or board.get("spaceName")
    atomic_write_text(board_path(board["spaceId"]), json.dumps(board, indent=2, ensure_ascii=False) + "\n")
    for card in cards_to_sync or []:
        atomic_write_text(card_md_path(board, card), render_card_md(board, card, space))


def wrap_line_count(text: str, max_chars: int) -> int:
    lines = 0
    for raw_line in text.splitlines() or [""]:
        words = raw_line.strip().split()
        if not words:
            lines += 1
            continue
        cur = 0
        count = 1
        for w in words:
            if cur == 0:
                if len(w) > max_chars:
                    count += math.ceil(len(w) / max_chars) - 1
                    cur = len(w) % max_chars or max_chars
                else:
                    cur = len(w)
            elif cur + 1 + len(w) <= max_chars:
                cur += 1 + len(w)
            else:
                count += 1
                if len(w) > max_chars:
                    count += math.ceil(len(w) / max_chars) - 1
                    cur = len(w) % max_chars or max_chars
                else:
                    cur = len(w)
        lines += count
    return lines


def estimate_height(card: dict) -> int:
    title = (card.get("title") or "").strip()
    body = (card.get("body") or "").strip()
    preview_raw = re.sub(r"^\s*[-*]\s+\[[ xX]\]\s*", "• ", body, flags=re.MULTILINE)
    preview_raw = re.sub(r"\*\*([^*]+)\*\*", r"\1", preview_raw)
    preview_raw = re.sub(r"__([^_]+)__", r"\1", preview_raw)
    preview_raw = re.sub(r"`([^`]+)`", r"\1", preview_raw).strip()
    preview = preview_raw[:115].rstrip() + "…" if len(preview_raw) > 115 else preview_raw
    title_lines = min(5, max(1, wrap_line_count(title or "Card", 25)))
    body_lines = min(6, wrap_line_count(preview, 30)) if preview else 0
    agent_h = 22 if (card.get("agent") or {}).get("terminal") else 0
    return 88 + title_lines * 20 + (body_lines * 17 + 8 if body_lines else 0) + agent_h


def rect_overlaps(ax: int, ay: int, aw: int, ah: int, bx: int, by: int, bw: int, bh: int, pad: int = 24) -> bool:
    return not (ax + aw + pad <= bx or bx + bw + pad <= ax or ay + ah + pad <= by or by + bh + pad <= ay)


def collides_any(x: int, y: int, h: int, cards: list[dict], ignore_id: str | None = None) -> bool:
    for c in cards:
        if ignore_id and c.get("id") == ignore_id:
            continue
        if rect_overlaps(x, y, CARD_WIDTH, h, int(c.get("x", 0)), int(c.get("y", 0)), CARD_WIDTH, estimate_height(c)):
            return True
    return False


def find_card(board: dict, ref: str) -> dict | None:
    needle = ref.strip().lstrip("#").upper()
    for c in board["cards"]:
        if c.get("code", "").upper() == needle or c.get("id") == ref.strip():
            return c
    return None


def pick_position(
    board: dict,
    new_height: int,
    x: int | None = None,
    y: int | None = None,
    near: str | None = None,
    side: str = "below",
    column: int | None = None,
    cols: int = 2,
    after_cards: list[dict] | None = None,
) -> tuple[int, int]:
    cards = [c for c in board["cards"] if not c.get("archived")]
    if x is not None and y is not None:
        return snap(x), snap(y)

    if near:
        anchor = find_card(board, near)
        if not anchor:
            raise SystemExit(f"Anchor card not found for --near: {near!r}")
        ax = int(anchor.get("x", 16))
        ay = int(anchor.get("y", 16))
        ah = estimate_height(anchor)
        if side == "right":
            cx, cy = snap(ax + CARD_WIDTH + DAG_GAP_X), snap(ay)
            for _ in range(30):
                if not collides_any(cx, cy, new_height, cards):
                    return cx, cy
                cy = snap(cy + 136)
            return cx, cy
        cx, cy = snap(ax), snap(ay + ah + GAP_Y)
        for _ in range(30):
            if not collides_any(cx, cy, new_height, cards):
                return cx, cy
            cy = snap(cy + 40)
        return cx, cy

    if after_cards:
        # Place cleanly to the right of the rightmost prerequisite, stacking parallel branches vertically.
        max_x = max(int(c.get("x", 16)) for c in after_cards)
        avg_y = sum(int(c.get("y", 16)) for c in after_cards) / len(after_cards)
        cx = snap(max_x + CARD_WIDTH + DAG_GAP_X)
        cy = snap(avg_y)
        for _ in range(40):
            if not collides_any(cx, cy, new_height, cards):
                return cx, cy
            cy = snap(cy + 32)
        return cx, cy

    if column is not None:
        col = max(0, int(column))
        stride = CARD_WIDTH + (DAG_GAP_X if board["edges"] else GAP_X)
        cx = snap(16 + col * stride)
        col_bottom = 16
        for c in cards:
            if abs(int(c.get("x", 0)) - cx) < CARD_WIDTH * 0.7:
                col_bottom = max(col_bottom, int(c.get("y", 0)) + estimate_height(c) + GAP_Y)
        cy = snap(col_bottom)
        while collides_any(cx, cy, new_height, cards):
            cy = snap(cy + 24)
        return cx, cy

    step_x = CARD_WIDTH + GAP_X
    col_bottoms = [16] * max(1, cols)
    for c in cards:
        col_idx = max(0, min(cols - 1, round((int(c.get("x", 16)) - 16) / step_x)))
        col_bottoms[col_idx] = max(col_bottoms[col_idx], int(c.get("y", 16)) + estimate_height(c) + GAP_Y)

    order = sorted(range(cols), key=lambda i: col_bottoms[i])
    for col_idx in order:
        cx = snap(16 + col_idx * step_x)
        cy = snap(col_bottoms[col_idx])
        if not collides_any(cx, cy, new_height, cards):
            return cx, cy

    for row in range(60):
        for col_idx in range(cols):
            cx = snap(16 + col_idx * step_x)
            cy = snap(16 + row * 128)
            if not collides_any(cx, cy, new_height, cards):
                return cx, cy
    return 16, 16


def next_code(board: dict) -> str:
    used = {c.get("code", "").upper() for c in board["cards"]}
    num = max(1, int(board.get("nextNum") or 1))
    while f"C-{num:02d}" in used:
        num += 1
    board["nextNum"] = num + 1
    return f"C-{num:02d}"


def format_ref(board: dict, card: dict) -> str:
    md = display_path(card_md_path(board, card))
    title = re.sub(r"\s+", " ", str(card.get("title") or "Untitled")).strip().replace('"', "'")
    return f'[card #{card["code"]} · {card["type"]} · "{title}" · {md}]'


def add_edge(board: dict, from_card: dict, to_card: dict) -> tuple[dict, bool]:
    if from_card["id"] == to_card["id"]:
        raise SystemExit("Cannot connect a card to itself.")
    for e in board["edges"]:
        if e.get("from") == from_card["id"] and e.get("to") == to_card["id"]:
            return e, False
    edge = {
        "id": f"edge_{int(datetime.now(timezone.utc).timestamp() * 1000):x}_{from_card['code'].lower()}_{to_card['code'].lower()}",
        "from": from_card["id"],
        "to": to_card["id"],
    }
    board["edges"].append(edge)
    return edge, True


def cmd_spaces(args: argparse.Namespace) -> None:
    spaces = list_herdr_spaces()
    if args.json:
        print(json.dumps(spaces, indent=2, ensure_ascii=False))
        return
    for sp in spaces:
        mark = "*" if sp.get("active") else " "
        print(f"{mark} {sp.get('id')}  {sp.get('name')}  ({sp.get('folder') or ''})")


def cmd_list(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    if getattr(args, "all", False):
        cards = board["cards"]
    elif getattr(args, "archived", False):
        cards = [c for c in board["cards"] if c.get("archived")]
    else:
        cards = [c for c in board["cards"] if not c.get("archived")]
    if args.status:
        cards = [c for c in cards if c.get("status") == args.status]
    if args.type:
        cards = [c for c in cards if c.get("type") == args.type]
    by_id = {c["id"]: c for c in board["cards"]}
    visible_ids = {c["id"] for c in cards}
    visible_frames = [
        serialize_frame(board, f)
        for f in board_frames(board)
        if isinstance(f, dict) and any(cid in visible_ids for cid in (f.get("cardIds") or []))
    ]
    if args.json:
        out_cards = []
        for c in cards:
            deps, blocks = card_relations(board, c["id"])
            out_cards.append(
                {
                    **c,
                    "agent": c.get("agent"),
                    "frame": card_frame(board, c["id"]),
                    "dependsOn": deps,
                    "blocks": blocks,
                    "mdPath": display_path(card_md_path(board, c)),
                    "ref": format_ref(board, c),
                }
            )
        out_edges = []
        for e in board["edges"]:
            if e.get("from") not in by_id or e.get("to") not in by_id:
                continue
            item = {
                "id": e.get("id"),
                "from": by_id[e["from"]]["code"],
                "to": by_id[e["to"]]["code"],
            }
            if is_loop_edge(e):
                item.update(
                    {
                        "kind": "loop",
                        "loopId": e.get("loopId") or "L-01",
                        "until": str(e.get("until") or "").strip(),
                        "iteration": max(1, int(e.get("iteration") or 1)),
                        "maxIterations": max(1, int(e.get("maxIterations") or DEFAULT_LOOP_MAX)),
                        "passed": bool(e.get("passed")),
                    }
                )
            out_edges.append(item)
        print(
            json.dumps(
                {"space": space, "cards": out_cards, "edges": out_edges, "frames": visible_frames},
                indent=2,
                ensure_ascii=False,
            )
        )
        return
    vis_loops = [e for e in loop_edges(board) if e.get("from") in visible_ids and e.get("to") in visible_ids]
    vis_deps = [e for e in dep_edges(board) if e.get("from") in visible_ids and e.get("to") in visible_ids]
    counts = [f"{len(cards)} card(s)", f"{len(vis_deps)} edge(s)"]
    if vis_loops:
        counts.append(f"{len(vis_loops)} loop(s)")
    if visible_frames:
        counts.append(f"{len(visible_frames)} frame(s)")
    print(f"Space: {space.get('name')} ({space.get('id')}) — {', '.join(counts)}")
    for c in cards:
        deps, blocks = card_relations(board, c["id"])
        rel = []
        if deps:
            rel.append(f"← {','.join(deps)}")
        if blocks:
            rel.append(f"→ {','.join(blocks)}")
        rel_str = f"  [{' | '.join(rel)}]" if rel else ""
        fr = card_frame(board, c["id"])
        fr_str = f"  {{{fr['title']}}}" if fr else ""
        ag = c.get("agent")
        ag_str = f"  @{ag['terminal']}" if isinstance(ag, dict) and ag.get("terminal") else ""
        print(
            f"  #{c['code']} [{c['type']}/{c['status']}/{c.get('priority', 'med')}] "
            f"({c.get('x', 0)},{c.get('y', 0)}) {c['title']}{fr_str}{ag_str}{rel_str}"
        )
    if vis_loops:
        print("Loops:")
        for e in vis_loops:
            gate_code = by_id[e["from"]]["code"]
            entry_code = by_id[e["to"]]["code"]
            lid = e.get("loopId") or "L-01"
            cur = max(1, int(e.get("iteration") or 1))
            mx = max(1, int(e.get("maxIterations") or DEFAULT_LOOP_MAX))
            state = "passed" if e.get("passed") else f"{cur}/{mx}"
            until = f" · until: {str(e.get('until')).strip()}" if str(e.get("until") or "").strip() else ""
            print(f"  {lid}: #{gate_code} ↺ #{entry_code} ({state}){until}")
    if visible_frames:
        print("Frames:")
        for fr in visible_frames:
            codes = ", ".join(f"#{code}" for code in fr["cards"])
            print(f"  [{fr['colorKey']}] {fr['title']} ({fr['id']}): {codes}")


def cmd_add(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    after_cards = []
    for code in args.after or []:
        dep = find_card(board, code)
        if not dep:
            raise SystemExit(f"Prerequisite card not found for --after: {code!r}")
        after_cards.append(dep)

    body = (args.body or "").replace("\\n", "\n").rstrip()
    draft = {"title": args.title.strip(), "body": body}
    est_h = estimate_height(draft)
    x, y = pick_position(
        board,
        est_h,
        x=args.x,
        y=args.y,
        near=args.near,
        side=args.side,
        column=args.column,
        cols=args.cols,
        after_cards=after_cards or None,
    )
    max_z = max((int(c.get("z") or 0) for c in board["cards"]), default=0)
    now = now_iso()
    code = next_code(board)
    card = {
        "id": f"card_{int(datetime.now(timezone.utc).timestamp() * 1000):x}_{code.lower().replace('-', '')}",
        "code": code,
        "type": args.type,
        "status": args.status,
        "priority": args.priority,
        "title": args.title.strip(),
        "body": body,
        "images": [],
        "archived": False,
        "x": x,
        "y": y,
        "z": max_z + 1,
        "createdAt": now,
        "updatedAt": now,
    }
    board["cards"].append(card)
    synced = [card]
    for dep in after_cards:
        add_edge(board, dep, card)
        synced.append(dep)
    added_frame = None
    if getattr(args, "frame", None):
        added_frame = add_card_to_named_frame(board, card["id"], args.frame)
    if after_cards and board.get("autoFlow"):
        arrange_by_deps(board)
    save_board_and_cards(board, space, synced)
    md = display_path(card_md_path(board, card))
    if args.json:
        payload = {"space": space, "card": card, "mdPath": md, "ref": format_ref(board, card)}
        if added_frame:
            payload["frame"] = serialize_frame(board, added_frame)
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return
    deps_msg = f" after {', '.join('#' + d['code'] for d in after_cards)}" if after_cards else ""
    frame_msg = f" in frame {added_frame['title']!r}" if added_frame else ""
    print(f"Created #{card['code']} ({card['type']}/{card['status']}) at ({x}, {y}){deps_msg}{frame_msg} in {space.get('name')}")
    print(f"File: {md}")
    print(f"Ref:  {format_ref(board, card)}")


def toggle_checklist(body: str, needle: str, checked: bool) -> str:
    mark = "x" if checked else " "
    out = []
    matched = False
    for line in body.splitlines():
        if not matched and re.match(r"^\s*[-*]\s+\[[ xX]\]", line) and needle.lower() in line.lower():
            line = re.sub(r"\[[ xX]\]", f"[{mark}]", line, count=1)
            matched = True
        out.append(line)
    return "\n".join(out)


def cmd_update(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r} in space {space.get('name')}")
    if args.title is not None:
        card["title"] = args.title.strip()
    if args.type is not None:
        card["type"] = args.type
    if args.status is not None:
        card["status"] = args.status
    if args.priority is not None:
        card["priority"] = args.priority
    if args.body is not None:
        card["body"] = args.body.replace("\\n", "\n").rstrip()
    if args.append:
        extra = args.append.replace("\\n", "\n").rstrip()
        cur = (card.get("body") or "").rstrip()
        card["body"] = f"{cur}\n{extra}".strip() if cur else extra
    for item in args.check or []:
        card["body"] = toggle_checklist(card.get("body") or "", item, True)
    for item in args.uncheck or []:
        card["body"] = toggle_checklist(card.get("body") or "", item, False)
    if args.x is not None:
        card["x"] = snap(args.x)
    if args.y is not None:
        card["y"] = snap(args.y)
    card["updatedAt"] = now_iso()
    save_board_and_cards(board, space, [card])
    if args.json:
        print(json.dumps({"space": space, "card": card, "ref": format_ref(board, card)}, indent=2, ensure_ascii=False))
        return
    print(f"Updated #{card['code']} ({card['type']}/{card['status']}) at ({card['x']}, {card['y']})")


def cmd_connect(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    src = find_card(board, args.src)
    dst = find_card(board, args.dst)
    if not src:
        raise SystemExit(f"Source card not found: {args.src!r}")
    if not dst:
        raise SystemExit(f"Target card not found: {args.dst!r}")
    edge, created = add_edge(board, src, dst)
    if created:
        if board.get("autoFlow"):
            arrange_by_deps(board)
        save_board_and_cards(board, space, [src, dst])
        print(f"Connected #{src['code']} → #{dst['code']} in {space.get('name')}")
    else:
        print(f"Already connected: #{src['code']} → #{dst['code']}")


def cmd_disconnect(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    if args.all:
        card = find_card(board, args.src)
        if not card:
            raise SystemExit(f"Card not found: {args.src!r}")
        touched_ids = {card["id"]}
        kept = []
        removed = 0
        for e in board["edges"]:
            if e.get("from") == card["id"] or e.get("to") == card["id"]:
                touched_ids.add(e.get("from"))
                touched_ids.add(e.get("to"))
                removed += 1
            else:
                kept.append(e)
        board["edges"] = kept
        touched = [c for c in board["cards"] if c["id"] in touched_ids]
        save_board_and_cards(board, space, touched)
        print(f"Removed {removed} connection(s) touching #{card['code']}")
        return

    if not args.dst:
        raise SystemExit("Provide both <from> and <to>, or use --all <card>.")
    src = find_card(board, args.src)
    dst = find_card(board, args.dst)
    if not src or not dst:
        raise SystemExit("Source or target card not found.")
    before = len(board["edges"])
    board["edges"] = [e for e in board["edges"] if not (e.get("from") == src["id"] and e.get("to") == dst["id"])]
    if len(board["edges"]) == before:
        print(f"No connection found between #{src['code']} and #{dst['code']}")
        return
    save_board_and_cards(board, space, [src, dst])
    print(f"Disconnected #{src['code']} → #{dst['code']}")


def cmd_move(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    card["x"] = snap(args.x)
    card["y"] = snap(args.y)
    card["updatedAt"] = now_iso()
    save_board_and_cards(board, space, [card])
    print(f"Moved #{card['code']} to ({card['x']}, {card['y']})")


def layout_sugiyama_units(
    units: list[dict],
    unit_edges: list[dict],
    start_x: int,
    start_y: int,
    gap_x: int,
    gap_y: int,
) -> tuple[dict[str, tuple[int, int]], int, int]:
    if not units:
        return {}, start_y, 0
    id_set = {u["id"] for u in units}
    out_adj: dict[str, list[str]] = {u["id"]: [] for u in units}
    in_adj: dict[str, list[str]] = {u["id"]: [] for u in units}
    for e in unit_edges:
        u, v = e.get("from"), e.get("to")
        if u not in id_set or v not in id_set or u == v:
            continue
        if v not in out_adj[u]:
            out_adj[u].append(v)
        if u not in in_adj[v]:
            in_adj[v].append(u)

    def root_key(u: dict) -> tuple[int, str]:
        return (-len(out_adj[u["id"]]), u.get("code", ""))

    indeg = {u["id"]: len(in_adj[u["id"]]) for u in units}
    layer: dict[str, int] = {}
    visited: set[str] = set()
    q: deque[str] = deque()
    for u in sorted(units, key=root_key):
        if indeg[u["id"]] == 0:
            layer[u["id"]] = 0
            q.append(u["id"])

    while len(visited) < len(units):
        if not q:
            rem = sorted(
                (u for u in units if u["id"] not in visited),
                key=lambda u: (indeg[u["id"]], -len(out_adj[u["id"]]), u.get("code", "")),
            )
            pick = rem[0]
            parent_layers = [layer[pid] for pid in in_adj[pick["id"]] if pid in layer]
            layer[pick["id"]] = (max(parent_layers) + 1) if parent_layers else 0
            q.append(pick["id"])
        while q:
            u = q.popleft()
            if u in visited:
                continue
            visited.add(u)
            lu = layer.get(u, 0)
            for v in out_adj[u]:
                if v in visited:
                    continue
                layer[v] = max(layer.get(v, 0), lu + 1)
                indeg[v] = max(0, indeg[v] - 1)
                if indeg[v] == 0:
                    q.append(v)

    for u in units:
        uid = u["id"]
        if not in_adj[uid] and out_adj[uid]:
            min_child = min(layer.get(vid, 0) for vid in out_adj[uid])
            if min_child > 1:
                layer[uid] = min_child - 1

    min_l = min(layer.get(u["id"], 0) for u in units)
    max_l = 0
    for u in units:
        l = layer.get(u["id"], 0) - min_l
        layer[u["id"]] = l
        if l > max_l:
            max_l = l

    # Expand long edges (> 1 layer) with virtual corridor nodes so units never cover passing arrows.
    corridor_height = 44
    nodes: dict[str, dict] = {}
    v_out: dict[str, list[str]] = {}
    v_in: dict[str, list[str]] = {}
    for u in units:
        uid = u["id"]
        nodes[uid] = {"id": uid, "code": u.get("code", ""), "unit": u, "is_dummy": False, "w": u["w"], "h": u["h"]}
        v_out[uid] = []
        v_in[uid] = []

    def add_v_edge(u: str, v: str) -> None:
        if v not in v_out[u]:
            v_out[u].append(v)
        if u not in v_in[v]:
            v_in[v].append(u)

    dummy_seq = 0
    for u in units:
        uid = u["id"]
        lu = layer[uid]
        for vid in out_adj[uid]:
            lv = layer[vid]
            if lv <= lu:
                continue
            if lv - lu == 1:
                add_v_edge(uid, vid)
            else:
                prev = uid
                for ml in range(lu + 1, lv):
                    dummy_seq += 1
                    did = f"__dummy_{dummy_seq}"
                    nodes[did] = {"id": did, "code": f"{u.get('code', '')}~{ml}", "unit": None, "is_dummy": True, "w": 0, "h": corridor_height}
                    layer[did] = ml
                    v_out[did] = []
                    v_in[did] = []
                    add_v_edge(prev, did)
                    prev = did
                add_v_edge(prev, vid)

    layers: list[list[dict]] = [[] for _ in range(max_l + 1)]
    for node in nodes.values():
        layers[layer[node["id"]]].append(node)
    layers[0].sort(key=lambda n: (-len(v_out[n["id"]]), n["code"]))
    for l in range(1, max_l + 1):
        layers[l].sort(key=lambda n: n["code"])

    def order_map() -> dict[str, int]:
        m: dict[str, int] = {}
        for l_nodes in layers:
            for idx, item in enumerate(l_nodes):
                m[item["id"]] = idx
        return m

    for _ in range(4):
        for l in range(1, max_l + 1):
            pos = order_map()
            scores: dict[str, float] = {}
            for n in layers[l]:
                nid = n["id"]
                preds = [pid for pid in v_in[nid] if layer[pid] < l]
                scores[nid] = (sum(pos[pid] for pid in preds) / len(preds)) if preds else -1.0
            layers[l].sort(key=lambda item: (scores[item["id"]], item["code"]))
        for l in range(max_l - 1, -1, -1):
            pos = order_map()
            scores = {}
            for idx, n in enumerate(layers[l]):
                nid = n["id"]
                preds = [pid for pid in v_in[nid] if layer[pid] < l]
                succs = [vid for vid in v_out[nid] if layer[vid] > l]
                if l > 0 and not preds:
                    target_idx = (sum(pos[vid] for vid in succs) / len(succs)) if succs else 0.0
                    mid = (len(layers[l + 1]) - 1) / 2.0
                    scores[nid] = -1.0 if target_idx <= mid else float(len(layers[l]) + 1)
                elif succs:
                    scores[nid] = sum(pos[vid] for vid in succs) / len(succs)
                else:
                    scores[nid] = float(idx)
            layers[l].sort(key=lambda item: (scores[item["id"]], item["code"]))

    pos_y: dict[str, float] = {}

    def center_of(nid: str) -> float:
        return pos_y.get(nid, 0.0) + nodes[nid]["h"] / 2.0

    def pack_layer(l_nodes: list[dict], desired: dict[str, float]) -> None:
        first_anchored = next((i for i, n in enumerate(l_nodes) if n["id"] in desired), -1)
        if first_anchored > 0:
            anchor = l_nodes[first_anchored]
            top_cursor = desired[anchor["id"]] - anchor["h"] / 2.0
            for i in range(first_anchored - 1, -1, -1):
                n = l_nodes[i]
                y = top_cursor - gap_y - n["h"]
                pos_y[n["id"]] = y
                top_cursor = y

        has_placed = first_anchored > 0
        cursor = (pos_y[l_nodes[first_anchored - 1]["id"]] + l_nodes[first_anchored - 1]["h"] + gap_y) if has_placed else 0.0
        start_idx = first_anchored if first_anchored > 0 else 0

        for i in range(start_idx, len(l_nodes)):
            n = l_nodes[i]
            nid = n["id"]
            h = n["h"]
            if nid in desired:
                y = desired[nid] - h / 2.0
                if has_placed and y < cursor:
                    y = cursor
            else:
                y = cursor if has_placed else 0.0
            pos_y[nid] = y
            cursor = y + h + gap_y
            has_placed = True

    for l in range(max_l + 1):
        desired: dict[str, float] = {}
        if l > 0:
            for n in layers[l]:
                preds = [pid for pid in v_in[n["id"]] if layer[pid] < l and pid in pos_y]
                if preds:
                    desired[n["id"]] = sum(center_of(pid) for pid in preds) / len(preds)
        pack_layer(layers[l], desired)

    for l in range(max_l - 1, -1, -1):
        desired = {}
        for n in layers[l]:
            nid = n["id"]
            preds = [pid for pid in v_in[nid] if layer[pid] < l and pid in pos_y]
            succs = [vid for vid in v_out[nid] if layer[vid] > l and vid in pos_y]
            if l > 0 and not preds:
                continue
            if preds and succs:
                p_avg = sum(center_of(pid) for pid in preds) / len(preds)
                s_avg = sum(center_of(vid) for vid in succs) / len(succs)
                desired[nid] = (p_avg + s_avg) / 2.0
            elif succs:
                desired[nid] = sum(center_of(vid) for vid in succs) / len(succs)
            elif nid in pos_y:
                desired[nid] = center_of(nid)
        pack_layer(layers[l], desired)

    for l in range(1, max_l + 1):
        desired = {}
        for n in layers[l]:
            nid = n["id"]
            preds = [pid for pid in v_in[nid] if layer[pid] < l and pid in pos_y]
            succs = [vid for vid in v_out[nid] if layer[vid] > l and vid in pos_y]
            if not preds:
                continue
            p_avg = sum(center_of(pid) for pid in preds) / len(preds)
            if succs:
                s_avg = sum(center_of(vid) for vid in succs) / len(succs)
                desired[nid] = (p_avg + s_avg) / 2.0
            else:
                desired[nid] = p_avg
        pack_layer(layers[l], desired)

    min_y = min(pos_y.get(u["id"], 0.0) for u in units)
    positions: dict[str, tuple[int, int]] = {}
    cur_x = snap(start_x)
    max_bottom = start_y
    for l in range(max_l + 1):
        layer_w = max((n["w"] for n in layers[l] if not n["is_dummy"]), default=0)
        prev_bottom = None
        for n in layers[l]:
            y = snap(start_y + (pos_y.get(n["id"], 0.0) - min_y))
            if prev_bottom is not None and y < prev_bottom + gap_y:
                y = snap(prev_bottom + gap_y)
            prev_bottom = y + n["h"]
            if not n["is_dummy"] and n["unit"] is not None:
                positions[n["unit"]["id"]] = (cur_x, y)
                if prev_bottom > max_bottom:
                    max_bottom = prev_bottom
        cur_x = snap(cur_x + layer_w + gap_x)

    return positions, max_bottom, max_l + 1


def connected_components(
    cards: list[dict],
    live_edges: list[dict],
    frames: list[dict] | None = None,
) -> tuple[list[list[dict]], list[dict]]:
    by_id = {c["id"]: c for c in cards}
    undir: dict[str, set[str]] = {c["id"]: set() for c in cards}
    framed_ids: set[str] = set()
    for e in live_edges:
        u, v = e.get("from"), e.get("to")
        if u not in by_id or v not in by_id or u == v:
            continue
        undir[u].add(v)
        undir[v].add(u)
    for f in frames or []:
        if not isinstance(f, dict):
            continue
        members = [cid for cid in (f.get("cardIds") or []) if cid in by_id]
        for cid in members:
            framed_ids.add(cid)
        for cid in members[1:]:
            undir[members[0]].add(cid)
            undir[cid].add(members[0])

    seen: set[str] = set()
    connected: list[list[dict]] = []
    isolated: list[dict] = []
    for c in cards:
        cid = c["id"]
        if cid in seen:
            continue
        if not undir[cid] and cid not in framed_ids:
            seen.add(cid)
            isolated.append(c)
            continue
        comp: list[dict] = []
        stack = [cid]
        seen.add(cid)
        while stack:
            cur = stack.pop()
            comp.append(by_id[cur])
            for nxt in undir[cur]:
                if nxt not in seen:
                    seen.add(nxt)
                    stack.append(nxt)
        connected.append(comp)
    connected.sort(key=lambda comp: (-len(comp), min(c.get("code", "") for c in comp)))
    return connected, isolated


def compute_frame_top_pad(
    member_cards: list[dict],
    internal_loops: list[dict],
    local_pos: dict[str, tuple[int, int]],
) -> int:
    pad_top = snap(FRAME_PAD_TOP)
    if not internal_loops or not member_cards:
        return pad_top
    ys = [local_pos[c["id"]][1] for c in member_cards if c["id"] in local_pos]
    if not ys:
        return pad_top
    min_card_y = min(ys)
    for e in internal_loops:
        p_from = local_pos.get(e.get("from", ""))
        p_to = local_pos.get(e.get("to", ""))
        if not p_from or not p_to:
            continue
        lo_x = min(p_from[0], p_to[0])
        hi_x = max(p_from[0], p_to[0])
        cycle_top = min(p_from[1], p_to[1])
        for c in member_cards:
            p = local_pos.get(c["id"])
            if p and lo_x <= p[0] <= hi_x and p[1] < cycle_top:
                cycle_top = p[1]
        span_x = abs(p_to[0] - p_from[0])
        arch_lift = max(54.0, min(148.0, 56.0 + span_x * 0.16))
        mid_y = 0.125 * (p_from[1] + p_to[1] - 2) + 0.75 * (cycle_top - arch_lift)
        needed = math.ceil((min_card_y - mid_y) + 52)
        if needed > pad_top:
            pad_top = needed
    return snap(pad_top)


def layout_frame_unit(
    frame: dict,
    member_cards: list[dict],
    internal_edges: list[dict],
    internal_loops: list[dict],
) -> dict:
    sub_connected, sub_isolated = connected_components(member_cards, internal_edges)
    local_pos: dict[str, tuple[int, int]] = {}
    cur_y = 0
    max_cols = 1
    for i, sub in enumerate(sub_connected):
        sub_ids = {c["id"] for c in sub}
        sub_edges = [e for e in internal_edges if e.get("from") in sub_ids and e.get("to") in sub_ids]
        sub_has_loop = any(e.get("from") in sub_ids and e.get("to") in sub_ids for e in internal_loops)
        if i > 0 and sub_has_loop:
            cur_y = snap(cur_y + LOOP_HEADROOM)
        units = [{"id": c["id"], "code": c.get("code", ""), "w": CARD_WIDTH, "h": estimate_height(c)} for c in sub]
        pos, max_bottom, cols = layout_sugiyama_units(units, sub_edges, 0, cur_y, DAG_GAP_X, DAG_GAP_Y)
        local_pos.update(pos)
        max_cols = max(max_cols, cols)
        cur_y = snap(max_bottom + DAG_GAP_Y)

    if sub_isolated:
        cols = max(1, min(max(max_cols, 3), len(sub_isolated)))
        col_y = [cur_y] * cols
        for c in sorted(sub_isolated, key=lambda item: item.get("code", "")):
            best = min(range(cols), key=lambda idx: col_y[idx])
            x = snap(best * (CARD_WIDTH + GAP_X))
            y = snap(col_y[best])
            local_pos[c["id"]] = (x, y)
            col_y[best] = y + estimate_height(c) + GAP_Y

    min_x = min(local_pos[c["id"]][0] for c in member_cards)
    min_y = min(local_pos[c["id"]][1] for c in member_cards)
    max_x = max(local_pos[c["id"]][0] + CARD_WIDTH for c in member_cards)
    max_y = max(local_pos[c["id"]][1] + estimate_height(c) for c in member_cards)

    pad_top = compute_frame_top_pad(member_cards, internal_loops, local_pos)
    rel_pos = {
        c["id"]: (snap(FRAME_PAD_X + (local_pos[c["id"]][0] - min_x)), snap(pad_top + (local_pos[c["id"]][1] - min_y)))
        for c in member_cards
    }
    min_code = min((c.get("code", "") for c in member_cards), default=frame.get("id") or "")
    return {
        "id": frame["id"],
        "code": min_code,
        "cards": member_cards,
        "w": snap((max_x - min_x) + FRAME_PAD_X * 2),
        "h": snap((max_y - min_y) + pad_top + FRAME_PAD_BOTTOM),
        "rel_pos": rel_pos,
    }


def layout_flow_component(
    comp_cards: list[dict],
    comp_edges: list[dict],
    start_x: int,
    start_y: int,
    frames: list[dict] | None = None,
    comp_loops: list[dict] | None = None,
) -> tuple[int, int]:
    comp_ids = {c["id"] for c in comp_cards}
    card_to_frame: dict[str, str] = {}
    active_frames: list[tuple[dict, set[str]]] = []
    for f in frames or []:
        if not isinstance(f, dict):
            continue
        members = [cid for cid in (f.get("cardIds") or []) if cid in comp_ids]
        if not members:
            continue
        active_frames.append((f, set(members)))
        for cid in members:
            card_to_frame[cid] = f["id"]

    if not active_frames:
        units = [{"id": c["id"], "code": c.get("code", ""), "w": CARD_WIDTH, "h": estimate_height(c)} for c in comp_cards]
        positions, max_bottom, cols = layout_sugiyama_units(units, comp_edges, start_x, start_y, DAG_GAP_X, DAG_GAP_Y)
        for c in comp_cards:
            if c["id"] in positions:
                c["x"], c["y"] = positions[c["id"]]
        return max_bottom, cols

    by_id = {c["id"]: c for c in comp_cards}
    macro_units: list[dict] = []
    unit_id_by_card: dict[str, str] = {}
    for frame, member_ids in active_frames:
        member_cards = [by_id[cid] for cid in member_ids if cid in by_id]
        internal_edges = [e for e in comp_edges if e.get("from") in member_ids and e.get("to") in member_ids]
        internal_loops = [e for e in (comp_loops or []) if e.get("from") in member_ids and e.get("to") in member_ids]
        unit = layout_frame_unit(frame, member_cards, internal_edges, internal_loops)
        macro_units.append(unit)
        for c in member_cards:
            unit_id_by_card[c["id"]] = unit["id"]

    for c in comp_cards:
        if c["id"] in card_to_frame:
            continue
        macro_units.append({
            "id": c["id"],
            "code": c.get("code", ""),
            "cards": [c],
            "w": CARD_WIDTH,
            "h": estimate_height(c),
            "rel_pos": {c["id"]: (0, 0)},
        })
        unit_id_by_card[c["id"]] = c["id"]

    macro_edges: list[dict] = []
    seen_macro: set[tuple[str, str]] = set()
    for e in comp_edges:
        u = unit_id_by_card.get(e.get("from", ""))
        v = unit_id_by_card.get(e.get("to", ""))
        if not u or not v or u == v or (u, v) in seen_macro:
            continue
        seen_macro.add((u, v))
        macro_edges.append({"from": u, "to": v})

    positions, max_bottom, cols = layout_sugiyama_units(
        macro_units, macro_edges, start_x, start_y, FRAME_MACRO_GAP_X, FRAME_MACRO_GAP_Y
    )
    for unit in macro_units:
        base = positions.get(unit["id"])
        if not base:
            continue
        bx, by = base
        for c in unit["cards"]:
            dx, dy = unit["rel_pos"].get(c["id"], (0, 0))
            c["x"] = snap(bx + dx)
            c["y"] = snap(by + dy)
    return max_bottom, cols


def arrange_by_deps(board: dict, show_archived: bool = False) -> None:
    cards = [c for c in board["cards"] if bool(c.get("archived")) == show_archived]
    valid = {c["id"] for c in cards}
    edges = [e for e in dep_edges(board) if e.get("from") in valid and e.get("to") in valid and e.get("from") != e.get("to")]
    loops = [e for e in loop_edges(board) if e.get("from") in valid and e.get("to") in valid and e.get("from") != e.get("to")]
    frames = board_frames(board)
    connected, isolated = connected_components(cards, edges, frames)

    has_unframed_loop = any(
        not any(isinstance(f, dict) and e.get("from") in (f.get("cardIds") or []) and e.get("to") in (f.get("cardIds") or []) for f in frames)
        for e in loops
    )
    cur_y = 72 if has_unframed_loop else 16
    max_cols = 2
    for comp in connected:
        comp_ids = {c["id"] for c in comp}
        comp_edges = [e for e in edges if e.get("from") in comp_ids and e.get("to") in comp_ids]
        comp_loops = [e for e in loops if e.get("from") in comp_ids and e.get("to") in comp_ids]
        max_bottom, cols = layout_flow_component(comp, comp_edges, 16, cur_y, frames, comp_loops)
        max_cols = max(max_cols, cols)
        comp_has_frame = any(
            isinstance(f, dict) and any(cid in comp_ids for cid in (f.get("cardIds") or []))
            for f in frames
        )
        cur_y = snap(max_bottom + (FRAME_MACRO_GAP_Y if comp_has_frame else COMPONENT_GAP_Y))

    if isolated:
        cols = max(1, min(max_cols, len(isolated)))
        col_y = [cur_y] * cols
        rank = {"doing": 0, "todo": 1, "done": 2}
        step_x = CARD_WIDTH + GAP_X
        for c in sorted(isolated, key=lambda item: (rank.get(item.get("status"), 1), item.get("code", ""))):
            best = min(range(cols), key=lambda i: col_y[i])
            c["x"] = snap(16 + best * step_x)
            c["y"] = snap(col_y[best])
            col_y[best] = c["y"] + estimate_height(c) + GAP_Y


def cmd_arrange(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    show_archived = bool(getattr(args, "archived", False))
    cards = [c for c in board["cards"] if bool(c.get("archived")) == show_archived]
    if not cards:
        print("No cards to arrange.")
        return

    mode = args.group_by
    if mode == "auto":
        valid_ids = {c["id"] for c in cards}
        has_edges = any(e.get("from") in valid_ids and e.get("to") in valid_ids for e in board["edges"])
        has_frames = any(
            isinstance(f, dict) and any(cid in valid_ids for cid in (f.get("cardIds") or []))
            for f in board_frames(board)
        )
        mode = "deps" if has_edges else ("frame" if has_frames else "none")

    step_x = CARD_WIDTH + GAP_X
    if mode == "deps":
        arrange_by_deps(board, show_archived=show_archived)
    elif mode == "status":
        groups = ["todo", "doing", "done"]
        col_y = {g: 16 for g in groups}
        for c in sorted(cards, key=lambda item: item.get("code", "")):
            g = c.get("status") if c.get("status") in col_y else "todo"
            col = groups.index(g)
            c["x"] = snap(16 + col * step_x)
            c["y"] = snap(col_y[g])
            col_y[g] += estimate_height(c) + GAP_Y
    elif mode == "type":
        groups = list(VALID_TYPES)
        col_y = {g: 16 for g in groups}
        for c in sorted(cards, key=lambda item: item.get("code", "")):
            g = c.get("type") if c.get("type") in col_y else "task"
            col = groups.index(g)
            c["x"] = snap(16 + col * step_x)
            c["y"] = snap(col_y[g])
            col_y[g] += estimate_height(c) + GAP_Y
    elif mode == "frame":
        by_id = {c["id"]: c for c in cards}
        valid_ids = set(by_id)
        frame_step_x = CARD_WIDTH + 64
        col_idx = 0
        placed: set[str] = set()
        for f in board_frames(board):
            if not isinstance(f, dict):
                continue
            members = [by_id[cid] for cid in (f.get("cardIds") or []) if cid in valid_ids and cid not in placed]
            if not members:
                continue
            x = snap(24 + col_idx * frame_step_x)
            y = 56
            for c in sorted(members, key=lambda item: item.get("code", "")):
                c["x"] = x
                c["y"] = snap(y)
                y += estimate_height(c) + GAP_Y
                placed.add(c["id"])
            col_idx += 1
        unframed = [c for c in cards if c["id"] not in placed]
        if unframed:
            x = snap(24 + col_idx * frame_step_x)
            y = 56
            for c in sorted(unframed, key=lambda item: item.get("code", "")):
                c["x"] = x
                c["y"] = snap(y)
                y += estimate_height(c) + GAP_Y
    else:
        cols = max(1, args.cols)
        col_y = [16] * cols
        rank = {"doing": 0, "todo": 1, "done": 2}
        for c in sorted(cards, key=lambda item: (rank.get(item.get("status"), 1), item.get("code", ""))):
            best = min(range(cols), key=lambda i: col_y[i])
            c["x"] = snap(16 + best * step_x)
            c["y"] = snap(col_y[best])
            col_y[best] += estimate_height(c) + GAP_Y

    board["pan"] = {"x": 0, "y": 0}
    save_board_and_cards(board, space)
    print(f"Arranged {len(cards)} card(s) in {space.get('name')} (group-by={mode}).")


def cmd_loop(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    gate = find_card(board, args.gate)
    entry = find_card(board, args.entry)
    if not gate or not entry:
        raise SystemExit("Gate or entry card not found.")
    if gate["id"] == entry["id"]:
        raise SystemExit("Cannot loop a card directly onto itself.")
    existing = next((e for e in board["edges"] if e.get("from") == gate["id"] and e.get("to") == entry["id"]), None)
    if existing:
        existing["kind"] = "loop"
        existing.setdefault("loopId", next_loop_code(board))
        if args.until is not None:
            existing["until"] = args.until.strip()
        if args.max is not None:
            existing["maxIterations"] = max(1, int(args.max))
        existing.setdefault("iteration", 1)
        existing.setdefault("history", [])
        edge = existing
    else:
        edge = {
            "id": f"edge_{int(datetime.now(timezone.utc).timestamp() * 1000):x}_loop_{gate['code'].lower()}_{entry['code'].lower()}",
            "from": gate["id"],
            "to": entry["id"],
            "kind": "loop",
            "loopId": next_loop_code(board),
            "until": (args.until or "").strip(),
            "iteration": 1,
            "maxIterations": max(1, int(args.max or DEFAULT_LOOP_MAX)),
            "passed": False,
            "history": [],
        }
        board["edges"].append(edge)
    touched = compute_loop_nodes(board, edge)
    save_board_and_cards(board, space, touched)
    print(f"Loop {edge['loopId']}: #{gate['code']} ↺ #{entry['code']} (max={edge['maxIterations']}, until={edge.get('until')!r})")


def _parse_code_tokens(raw_items: list[str] | None) -> list[str]:
    tokens: list[str] = []
    for item in raw_items or []:
        for part in str(item).split(","):
            tok = part.strip()
            if tok:
                tokens.append(tok)
    return tokens


def cmd_show(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    deps, blocks = card_relations(board, card["id"])
    loops = compute_card_loops(board, card["id"])
    images = card.get("images") if isinstance(card.get("images"), list) else []
    body = (card.get("body") or "").rstrip()
    check_matches = re.findall(r"^\s*[-*]\s+\[([ xX])\]", body, flags=re.MULTILINE)
    checklist = (
        {"done": sum(1 for m in check_matches if m.lower() == "x"), "total": len(check_matches)}
        if check_matches
        else None
    )
    frame = card_frame(board, card["id"])
    payload = {
        "space": {"id": space.get("id"), "name": space.get("name"), "folder": space.get("folder")},
        "card": {
            **card,
            "agent": card.get("agent"),
            "frame": frame,
            "dependsOn": deps,
            "blocks": blocks,
            "loops": loops,
            "images": images,
            "checklist": checklist,
            "mdPath": display_path(card_md_path(board, card)),
            "ref": format_ref(board, card),
        },
    }
    if args.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
        return

    c = payload["card"]
    archived_tag = " [archived]" if c.get("archived") else ""
    print(f"#{c['code']} [{c['type']}/{c['status']}/{c.get('priority', 'med')}]{archived_tag} {c['title']}")
    print(f"Space: {space.get('name')} ({space.get('id')})")
    print(f"File:  {c['mdPath']}")
    if isinstance(c.get("agent"), dict) and c["agent"].get("terminal"):
        lbl = c["agent"].get("label") or c["agent"]["terminal"]
        print(f"Agent: {c['agent']['terminal']} ({lbl})")
    if frame:
        print(f"Frame: {frame['title']}")
    if deps:
        print(f"Depends on: {', '.join(f'#{d}' for d in deps)}")
    if blocks:
        print(f"Blocks:     {', '.join(f'#{b}' for b in blocks)}")
    if checklist:
        print(f"Checklist:  {checklist['done']}/{checklist['total']}")
    for lp in loops:
        state = "passed" if lp["passed"] else f"{lp['iteration']}/{lp['maxIterations']}"
        until = f" · until: {lp['until']}" if lp["until"] else ""
        print(f"Loop {lp['id']} ({lp['role']} · {state}): {' -> '.join(f'#{n}' for n in lp['nodes'])} ↺ #{lp['entry']}{until}")
        for h in lp["history"]:
            stamp = str(h.get("at") or "").replace("T", " ")[:16]
            reopened = h.get("reopened") if isinstance(h.get("reopened"), list) else []
            re_str = f" [reabertos: {', '.join(f'#{code}' for code in reopened)}]" if reopened else ""
            reason = f": {h['reason']}" if h.get("reason") else ""
            print(f"  - Iteração {h.get('iteration', 1)} → {h.get('nextIteration', 2)}" + (f" ({stamp})" if stamp else "") + re_str + reason)
    if images:
        print(f"Images ({len(images)}):")
        for im in images:
            if isinstance(im, dict):
                print(f"  [imagem {im.get('num', 1)}] {im.get('absPath') or im.get('relPath')}")
    if body:
        print()
        print(body)


def cmd_loop_retry(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    gate = find_card(board, args.gate)
    if not gate:
        raise SystemExit(f"Gate card not found: {args.gate!r}")
    reopen_tokens = _parse_code_tokens(getattr(args, "reopen", None))
    only_gate = bool(getattr(args, "only_gate", False))
    if only_gate and reopen_tokens:
        raise SystemExit("--only-gate and --reopen cannot be combined.")
    matches = [e for e in loop_edges(board) if e.get("from") == gate["id"]]
    if args.entry:
        entry = find_card(board, args.entry)
        if not entry:
            raise SystemExit(f"Entry card not found: {args.entry!r}")
        matches = [e for e in matches if e.get("to") == entry["id"]]
    if not matches:
        raise SystemExit(f"No loop edge starting from #{gate['code']}.")
    edge = matches[0]
    cur_iter = max(1, int(edge.get("iteration") or 1))
    max_iter = max(1, int(edge.get("maxIterations") or DEFAULT_LOOP_MAX))
    if cur_iter >= max_iter and not args.force:
        raise SystemExit(f"Loop {edge.get('loopId')} already reached max_iterations ({cur_iter}/{max_iter}). Pass --force to override.")

    cycle_cards = compute_loop_nodes(board, edge)
    if only_gate:
        reopen_cards = [gate]
    elif reopen_tokens:
        seen_ids: set[str] = set()
        reopen_cards = []
        for tok in reopen_tokens:
            found = find_card(board, tok)
            if not found:
                raise SystemExit(f"Card not found for --reopen: {tok!r}")
            if found["id"] not in seen_ids:
                seen_ids.add(found["id"])
                reopen_cards.append(found)
        if gate["id"] not in seen_ids:
            reopen_cards.append(gate)
    else:
        reopen_cards = list(cycle_cards)

    next_iter = cur_iter + 1
    now = now_iso()
    edge["iteration"] = next_iter
    edge["passed"] = False
    selective = only_gate or bool(reopen_tokens)
    hist_entry = {
        "iteration": cur_iter,
        "nextIteration": next_iter,
        "at": now,
        "reason": (args.reason or "").strip(),
    }
    if selective:
        hist_entry["reopened"] = [c["code"] for c in reopen_cards]
    edge.setdefault("history", []).append(hist_entry)

    for c in reopen_cards:
        c["status"] = "todo"
        c["updatedAt"] = now
    to_sync_by_id = {c["id"]: c for c in cycle_cards}
    for c in reopen_cards:
        to_sync_by_id[c["id"]] = c
    save_board_and_cards(board, space, list(to_sync_by_id.values()))
    reopened_str = ", ".join(f"#{c['code']}" for c in reopen_cards)
    print(f"Loop {edge.get('loopId')} -> iteration {next_iter}/{max_iter}. Reopened to todo: {reopened_str}")


def cmd_loop_pass(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    gate = find_card(board, args.gate)
    if not gate:
        raise SystemExit(f"Gate card not found: {args.gate!r}")
    matches = [e for e in loop_edges(board) if e.get("from") == gate["id"]]
    if not matches:
        raise SystemExit(f"No loop edge starting from #{gate['code']}.")
    now = now_iso()
    gate["status"] = "done"
    gate["updatedAt"] = now
    touched_by_id = {gate["id"]: gate}
    for edge in matches:
        edge["passed"] = True
        for c in compute_loop_nodes(board, edge):
            touched_by_id[c["id"]] = c
    save_board_and_cards(board, space, list(touched_by_id.values()))
    print(f"Loop passed at #{gate['code']} (status=done).")


def cmd_attach_image(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    images = card.setdefault("images", [])
    next_num = max((int(im.get("num") or 0) for im in images if isinstance(im, dict)), default=0) + 1
    helper = APP_HOME / "mods" / "canvas" / "canvas_images.py"
    if not helper.is_file():
        helper = Path(__file__).resolve().parent / "canvas_images.py"
    if not helper.is_file():
        helper = Path(__file__).resolve().parents[3] / "mod" / "canvas_images.py"
    if not helper.is_file():
        helper = Path(__file__).resolve().parents[2] / "mod" / "canvas_images.py"
    proc = subprocess.run(
        [
            "python3",
            str(helper),
            "attach",
            "--app-home",
            str(APP_HOME),
            "--space-slug",
            board["spaceSlug"],
            "--space-folder",
            space.get("folder") or "",
            "--prefix",
            card["code"].lower(),
            "--num",
            str(next_num),
            *args.paths,
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    res = json.loads((proc.stdout or "{}").strip() or "{}")
    attached = res.get("images") or []
    errors = res.get("errors") or []
    if not attached:
        errs = "; ".join(errors or ["No valid image attached."])
        raise SystemExit(errs)
    images.extend(attached)
    if args.mention:
        tags = " ".join(f"[imagem {im['num']}]" for im in attached)
        cur = (card.get("body") or "").rstrip()
        card["body"] = f"{cur}\n{tags}".strip() if cur else tags
    card["updatedAt"] = now_iso()
    save_board_and_cards(board, space, [card])
    if getattr(args, "json", False):
        print(json.dumps({"card": card["code"], "attached": attached, "errors": errors}, indent=2, ensure_ascii=False))
        return
    for im in attached:
        print(f"Attached [imagem {im['num']}] -> {im['relPath']} ({im['absPath']})")
    for err in errors:
        print(f"Warning: {err}", file=sys.stderr)


def cmd_archive(args: argparse.Namespace, archived: bool = True) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    now = now_iso()
    touched = []
    for code in args.codes:
        card = find_card(board, code)
        if not card:
            raise SystemExit(f"Card not found: {code!r}")
        card["archived"] = archived
        card["archivedAt"] = now if archived else None
        card["updatedAt"] = now
        touched.append(card)
    save_board_and_cards(board, space, touched)
    verb = "Archived" if archived else "Restored"
    codes_str = ", ".join(f"#{c['code']}" for c in touched)
    print(f"{verb} {len(touched)} card(s): {codes_str} in {space.get('name')}")


def cmd_delete(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    board["cards"] = [c for c in board["cards"] if c.get("id") != card.get("id")]
    touched_ids = set()
    kept_edges = []
    for e in board["edges"]:
        if e.get("from") == card["id"]:
            touched_ids.add(e.get("to"))
        elif e.get("to") == card["id"]:
            touched_ids.add(e.get("from"))
        else:
            kept_edges.append(e)
    board["edges"] = kept_edges
    # Canvas frames: forget the deleted card and drop frames left empty.
    release_cards_from_frames(board, {card["id"]})
    md = card_md_path(board, card)
    try:
        md.unlink()
    except FileNotFoundError:
        pass
    touched = [c for c in board["cards"] if c["id"] in touched_ids]
    save_board_and_cards(board, space, touched)
    print(f"Deleted #{card['code']} from {space.get('name')}")


def cmd_assign(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    terminal = args.terminal.strip()
    if not terminal or any(ch.isspace() for ch in terminal):
        raise SystemExit(f"Invalid terminal address: {args.terminal!r} (expected e.g. t7 or machine/t7)")
    now = now_iso()
    label = (args.label or "").strip() or terminal
    card["agent"] = {"terminal": terminal, "label": label, "assignedAt": now}
    card["updatedAt"] = now
    save_board_and_cards(board, space, [card])
    print(f"Assigned #{card['code']} to terminal {terminal} in {space.get('name')}")


def cmd_unassign(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    if not card.get("agent"):
        print(f"#{card['code']} has no linked terminal.")
        return
    card["agent"] = None
    card["updatedAt"] = now_iso()
    save_board_and_cards(board, space, [card])
    print(f"Unassigned #{card['code']} in {space.get('name')}")


def cmd_ref(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card = find_card(board, args.code)
    if not card:
        raise SystemExit(f"Card not found: {args.code!r}")
    print(format_ref(board, card))


def _resolve_card_ids(board: dict, raw_codes: list[str] | None) -> list[str]:
    tokens = _parse_code_tokens(raw_codes)
    ids: list[str] = []
    seen: set[str] = set()
    for tok in tokens:
        card = find_card(board, tok)
        if not card:
            raise SystemExit(f"Card not found: {tok!r}")
        if card["id"] not in seen:
            seen.add(card["id"])
            ids.append(card["id"])
    return ids


def cmd_frames(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    frames = [serialize_frame(board, f) for f in board_frames(board) if isinstance(f, dict)]
    if args.json:
        print(json.dumps({"space": space, "frames": frames}, indent=2, ensure_ascii=False))
        return
    if not frames:
        print(f"No frames in {space.get('name')}.")
        return
    print(f"Space: {space.get('name')} ({space.get('id')}) — {len(frames)} frame(s)")
    for fr in frames:
        codes = ", ".join(f"#{c}" for c in fr["cards"])
        print(f"  [{fr['colorKey']}] {fr['title']} ({fr['id']}): {codes}")


def cmd_frame(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    card_ids = _resolve_card_ids(board, args.codes)
    if not card_ids:
        raise SystemExit("Pass at least one card code to group into a frame.")
    release_cards_from_frames(board, set(card_ids))
    frames = board_frames(board)
    title = (args.title or "").strip() or next_frame_title(board)
    default_color = VALID_FRAME_COLORS[len(frames) % len(VALID_FRAME_COLORS)]
    color_key = resolve_frame_color(args.color, default_color)
    frame = {
        "id": f"frame_{int(datetime.now(timezone.utc).timestamp() * 1000):x}_{secrets.token_hex(2)}",
        "title": title,
        "colorKey": color_key,
        "cardIds": card_ids,
    }
    frames.append(frame)
    save_board_and_cards(board, space, [])
    ser = serialize_frame(board, frame)
    if args.json:
        print(json.dumps({"space": space, "frame": ser}, indent=2, ensure_ascii=False))
        return
    codes = ", ".join(f"#{c}" for c in ser["cards"])
    print(f"Created frame {ser['title']!r} ({ser['id']}, {ser['colorKey']}): {codes}")


def cmd_frame_update(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    frame = find_frame(board, args.frame)
    if not frame:
        raise SystemExit(f"Frame not found: {args.frame!r}. Run 'herdr-canvas frames' to list frames.")
    if args.title is not None and args.title.strip():
        frame["title"] = args.title.strip()
    if args.color is not None:
        frame["colorKey"] = resolve_frame_color(args.color, frame.get("colorKey"))

    cur_ids = list(frame.get("cardIds") or [])
    if args.cards:
        cur_ids = _resolve_card_ids(board, args.cards)
    if args.add:
        for cid in _resolve_card_ids(board, args.add):
            if cid not in cur_ids:
                cur_ids.append(cid)
    if args.remove:
        rm_ids = set(_resolve_card_ids(board, args.remove))
        cur_ids = [cid for cid in cur_ids if cid not in rm_ids]

    known = {c["id"] for c in board["cards"]}
    cur_ids = [cid for cid in cur_ids if cid in known]
    if cur_ids:
        release_cards_from_frames(board, set(cur_ids), keep_frame_id=frame.get("id"))
        frame["cardIds"] = cur_ids
        save_board_and_cards(board, space, [])
        ser = serialize_frame(board, frame)
        if args.json:
            print(json.dumps({"space": space, "frame": ser}, indent=2, ensure_ascii=False))
            return
        codes = ", ".join(f"#{c}" for c in ser["cards"])
        print(f"Updated frame {ser['title']!r} ({ser['id']}, {ser['colorKey']}): {codes}")
    else:
        board["frames"] = [f for f in board_frames(board) if f is not frame]
        save_board_and_cards(board, space, [])
        if args.json:
            print(json.dumps({"space": space, "removedFrame": frame.get("id")}, indent=2, ensure_ascii=False))
            return
        print(f"Removed empty frame {frame.get('title')!r} ({frame.get('id')}).")


def cmd_unframe(args: argparse.Namespace) -> None:
    space = resolve_space(args.space)
    board = load_board(space)
    frame = find_frame(board, args.frame)
    if not frame:
        raise SystemExit(f"Frame not found: {args.frame!r}. Run 'herdr-canvas frames' to list frames.")
    board["frames"] = [f for f in board_frames(board) if f is not frame]
    save_board_and_cards(board, space, [])
    print(f"Ungrouped frame {frame.get('title')!r} ({frame.get('id')}) in {space.get('name')} (cards preserved).")


def import_markdown_edits(board: dict, card: dict, snapshots: dict) -> None:
    """Preserve pending manual edits before copying a legacy board."""
    path = card_md_path(board, card)
    if not path.exists():
        snapshots[path] = None
        return
    raw = path.read_bytes()
    snapshots[path] = raw
    text = raw.decode("utf-8")
    match = re.match(r"^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$", text)
    if not match:
        raise SystemExit(f"Cannot parse {path}; repair the Markdown before migration")
    meta = {}
    for line in match.group(1).splitlines():
        if line and not line[0].isspace() and ":" in line:
            key, value = line.split(":", 1)
            meta[key.strip()] = value.strip()
    if meta.get("id") != card.get("code"):
        raise SystemExit(f"Card id in {path} does not match the board")
    rest = re.sub(r"^(?:\r?\n)+", "", match.group(2))
    heading = re.match(r"^#\s+([^\r\n]+)(?:\r?\n([\s\S]*))?$", rest)
    if not heading:
        raise SystemExit(f"Cannot parse title in {path}; repair the Markdown before migration")
    body = re.sub(r"^(?:\r?\n)+", "", heading.group(2) or "")
    body = re.sub(r"\r?\n?<!-- canvas-(?:images|loop-log) -->[\s\S]*$", "", body).rstrip()
    for key, valid in (("type", VALID_TYPES), ("status", VALID_STATUSES), ("priority", VALID_PRIORITIES)):
        if meta.get(key) in valid:
            card[key] = meta[key]
    if meta.get("archived") in ("true", "false"):
        card["archived"] = meta["archived"] == "true"
    agent = meta.get("agent", "").strip("\"' ")
    current_agent = card.get("agent") if isinstance(card.get("agent"), dict) else {}
    if agent and agent not in ("null", "~") and agent != current_agent.get("terminal"):
        card["agent"] = {"terminal": agent, "label": agent, "assignedAt": now_iso()}
    card["title"] = heading.group(1).strip()
    card["body"] = body


def cmd_migrate(args: argparse.Namespace) -> None:
    match = re.fullmatch(r"([a-zA-Z0-9._-]+)/(sp[a-zA-Z0-9_-]+)", args.space.strip())
    if not match:
        raise SystemExit("Use a machine-qualified space id, e.g. --space servidor-teste/sp123")
    machine, sid = match.groups()
    path = board_path(args.space)
    if not path.is_file():
        raise SystemExit(f"No legacy local board at {path}")
    raw = path.read_bytes()
    original = json.loads(raw)
    if original.get("spaceId") != args.space:
        raise SystemExit("Legacy board identity does not match the requested space")
    board = copy.deepcopy(original)
    slug = board.get("spaceSlug")
    if not isinstance(slug, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", slug):
        raise SystemExit("Invalid legacy board slug")
    if any(not isinstance(board.get(key), list) for key in ("cards", "edges")):
        raise SystemExit("Invalid legacy board")
    board.setdefault("frames", [])
    images = {}
    snapshots = {path: raw}
    refs_root = CARDS_DIR / slug / "refs"
    refs = refs_root.resolve()
    card_root = (CARDS_DIR / slug).resolve()
    if refs_root.is_symlink() or refs != card_root / "refs":
        raise SystemExit("Legacy refs directory must be a real directory inside the card folder")
    for card in board["cards"]:
        if not isinstance(card, dict) or not re.fullmatch(r"C-\d+", str(card.get("code", ""))):
            raise SystemExit("Invalid legacy card")
        import_markdown_edits(board, card, snapshots)
        for image in card.get("images") or []:
            name = image.get("filename") if isinstance(image, dict) else None
            if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]+", name) or name in (".", ".."):
                raise SystemExit("Invalid legacy image filename")
            src = refs / name
            if src.is_symlink() or src.parent != refs or not src.is_file():
                raise SystemExit(f"Legacy image missing or outside refs: {name}")
            if image.get("absPath") and Path(image["absPath"]).expanduser().resolve() != src:
                raise SystemExit(f"Legacy image path does not match its refs file: {name}")
            if image.get("relPath") not in (None, "", f"refs/{name}"):
                raise SystemExit(f"Unexpected legacy image relative path: {name}")
            if src.stat().st_size > 5 * 1024 * 1024:
                raise SystemExit(f"Legacy image exceeds 5 MiB: {name}")
            data = src.read_bytes()
            snapshots[src] = data
            images[name] = base64.b64encode(data).decode("ascii")
    def source_unchanged():
        for file, expected in snapshots.items():
            try:
                actual = file.read_bytes()
            except FileNotFoundError:
                actual = None
            if actual != expected:
                return False
        return True
    bundle = json.dumps({"board": board, "images": images}, ensure_ascii=False).encode("utf-8")
    if len(bundle) > 32 * 1024 * 1024:
        raise SystemExit("Migration bundle exceeds 32 MiB")
    name = str(board.get("spaceName") or sid)
    base = ["hc", "exec", "--on", machine, "--timeout", "120"]
    discovery = Path(__file__).resolve().with_name("canvas_discovery.py").read_text(encoding="utf-8")
    command = ["python3", "-c", discovery, "bridge"]
    try:
        preview = subprocess.run(base + command + ["get", sid, name, ""], capture_output=True, timeout=130)
    except subprocess.TimeoutExpired as exc:
        raise SystemExit("Tempo esgotado ao consultar o destino remoto; nenhum board foi copiado. Confira a conexão e tente novamente.") from exc
    except OSError as exc:
        raise SystemExit(f"Não foi possível iniciar hc para consultar o destino: {exc}") from exc
    if preview.returncode:
        raise SystemExit(f"Could not query remote board: {preview.stderr.decode('utf-8', 'replace').strip()}")
    state = json.loads(preview.stdout)
    if state.get("protocol") != 1 or state.get("revision") != "missing":
        raise SystemExit("Remote board already exists or has an incompatible protocol; nothing was copied")
    print(f"Legacy board: {len(board['cards'])} card(s), {len(images)} image(s), {len(bundle)} bytes")
    if not args.apply:
        print("Preview only; no board data was copied. Add --apply to copy; the local board is retained.")
        return
    if not source_unchanged():
        raise SystemExit("Local source changed during preparation; nothing was copied")
    try:
        result = subprocess.run(base + ["-i"] + command + ["import", sid, name, "", "missing"],
                                input=bundle, capture_output=True, timeout=130)
    except subprocess.TimeoutExpired as exc:
        raise SystemExit("Migration result is unknown because hc timed out; inspect the remote board before retrying. The local source was retained.") from exc
    except OSError as exc:
        raise SystemExit(f"Could not start hc for migration: {exc}. The local source was retained.") from exc
    if result.returncode:
        raise SystemExit("Migration not confirmed; inspect the remote board before retrying: "
                         + result.stderr.decode("utf-8", "replace").strip())
    try:
        reply = json.loads(result.stdout)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise SystemExit("Migration result is unknown because the remote reply was incomplete; inspect the remote board before retrying. The local source was retained.") from exc
    if reply.get("error") or not reply.get("revision"):
        raise SystemExit("Migration was not applied: " + str(reply.get("error") or "invalid response"))
    if not source_unchanged():
        raise SystemExit("Remote copy created, but the local source changed during migration; review both boards")
    print("Remote board created. The original local board and images were preserved.")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="herdr-canvas", description="Manage Herdr Canvas cards and dependencies per space.")
    sub = p.add_subparsers(dest="command", required=True)

    bridge = sub.add_parser("bridge", help=argparse.SUPPRESS)
    bridge.add_argument("action", choices=("get", "put", "begin", "append", "discard", "image", "image-store", "image-remove", "import"))
    bridge.add_argument("space_id")
    bridge.add_argument("space_name")
    bridge.add_argument("space_folder")
    bridge.add_argument("revision", nargs="?")
    bridge.add_argument("payload", nargs="?")
    bridge.set_defaults(func=cmd_bridge)

    migrate = sub.add_parser("migrate", help="Copy a legacy local remote-space board to its machine")
    migrate.add_argument("--space", required=True, help="Machine-qualified space id, e.g. servidor-teste/sp123")
    migrate.add_argument("--apply", action="store_true", help="Copy after preview; default only checks the destination and prepares the bundle")
    migrate.set_defaults(func=cmd_migrate)

    sp = sub.add_parser("spaces", help="List available Herdr spaces")
    sp.add_argument("--json", action="store_true")
    sp.set_defaults(func=cmd_spaces)

    ls = sub.add_parser("list", help="List cards and dependencies in a space")
    ls.add_argument("--space", help="Space id or name (default: auto-detect)")
    ls.add_argument("--status", choices=VALID_STATUSES)
    ls.add_argument("--type", choices=VALID_TYPES)
    ls.add_argument("--archived", action="store_true", help="Show only archived cards")
    ls.add_argument("--all", action="store_true", help="Include both active and archived cards")
    ls.add_argument("--json", action="store_true")
    ls.set_defaults(func=cmd_list)

    sh = sub.add_parser("show", help="Show full metadata, loops, images, and body/checklist of a single card")
    sh.add_argument("code", help="Card code or id (e.g. C-28)")
    sh.add_argument("--space", help="Space id or name (default: auto-detect)")
    sh.add_argument("--json", action="store_true")
    sh.set_defaults(func=cmd_show)

    add = sub.add_parser("add", help="Create a new card on the space canvas")
    add.add_argument("--title", required=True, help="Card title")
    add.add_argument("--type", choices=VALID_TYPES, default="task")
    add.add_argument("--status", choices=VALID_STATUSES, default="todo")
    add.add_argument("--priority", choices=VALID_PRIORITIES, default="med")
    add.add_argument("--body", default="", help="Markdown description / checklist")
    add.add_argument("--space", help="Space id or name (default: auto-detect)")
    add.add_argument("--after", action="append", help="Connect prerequisite card(s) -> new card (repeatable, e.g. --after C-01)")
    add.add_argument("--frame", help="Add the new card to a named frame (creates the frame if it does not exist)")
    add.add_argument("--x", type=int, help="Explicit X coordinate (snapped to 8px)")
    add.add_argument("--y", type=int, help="Explicit Y coordinate (snapped to 8px)")
    add.add_argument("--near", help="Place near an existing card code (e.g. C-01)")
    add.add_argument("--side", choices=("below", "right"), default="below")
    add.add_argument("--column", type=int, help="Stack at bottom of 0-based column N")
    add.add_argument("--cols", type=int, default=2, help="Column count for default auto-placement")
    add.add_argument("--json", action="store_true")
    add.set_defaults(func=cmd_add)

    upd = sub.add_parser("update", help="Update an existing card")
    upd.add_argument("code", help="Card code (e.g. C-01)")
    upd.add_argument("--space", help="Space id or name")
    upd.add_argument("--title")
    upd.add_argument("--type", choices=VALID_TYPES)
    upd.add_argument("--status", choices=VALID_STATUSES)
    upd.add_argument("--priority", choices=VALID_PRIORITIES)
    upd.add_argument("--body", help="Replace full description")
    upd.add_argument("--append", help="Append line(s) to description")
    upd.add_argument("--check", action="append", help="Mark first matching checklist item done")
    upd.add_argument("--uncheck", action="append", help="Mark first matching checklist item undone")
    upd.add_argument("--x", type=int)
    upd.add_argument("--y", type=int)
    upd.add_argument("--json", action="store_true")
    upd.set_defaults(func=cmd_update)

    cn = sub.add_parser("connect", help="Connect directed dependency: <from> -> <to>")
    cn.add_argument("src", help="Prerequisite card code (e.g. C-01)")
    cn.add_argument("dst", help="Dependent card code (e.g. C-02)")
    cn.add_argument("--space")
    cn.set_defaults(func=cmd_connect)

    dc = sub.add_parser("disconnect", help="Remove directed dependency edge(s)")
    dc.add_argument("src", help="Source card code (or card code with --all)")
    dc.add_argument("dst", nargs="?", help="Target card code")
    dc.add_argument("--all", action="store_true", help="Remove all edges touching <src>")
    dc.add_argument("--space")
    dc.set_defaults(func=cmd_disconnect)

    lp = sub.add_parser("loop", help="Create or update a cyclic loop back-edge: <gate> ↺ <entry>")
    lp.add_argument("gate", help="Gate card code where exit condition is evaluated (e.g. C-08)")
    lp.add_argument("entry", help="Entry card code where the cycle restarts on failure (e.g. C-06)")
    lp.add_argument("--until", help="Exit condition required to leave the loop")
    lp.add_argument("--max", type=int, default=DEFAULT_LOOP_MAX, help="Max iterations before stopping (default: 5)")
    lp.add_argument("--space")
    lp.set_defaults(func=cmd_loop)

    lpr = sub.add_parser("loop-retry", help="Advance loop iteration, log reason, and reopen cycle cards (or a subset) to todo")
    lpr.add_argument("gate", help="Gate card code (e.g. C-08)")
    lpr.add_argument("--entry", help="Specific entry card code if gate has multiple loops")
    lpr.add_argument("--reason", default="", help="Short failure reason recorded in the loop log")
    lpr.add_argument("--reopen", action="append", help="Reopen only these card code(s) plus the gate (comma-separated or repeatable, e.g. --reopen C-02,C-04)")
    lpr.add_argument("--only-gate", action="store_true", help="Reopen only the gate card to todo, keeping other cycle cards as-is")
    lpr.add_argument("--force", action="store_true", help="Allow exceeding max_iterations")
    lpr.add_argument("--space")
    lpr.set_defaults(func=cmd_loop_retry)

    lpp = sub.add_parser("loop-pass", help="Mark gate done and satisfy the loop")
    lpp.add_argument("gate", help="Gate card code (e.g. C-08)")
    lpp.add_argument("--space")
    lpp.set_defaults(func=cmd_loop_pass)

    mv = sub.add_parser("move", help="Move a card to explicit coordinates")
    mv.add_argument("code")
    mv.add_argument("--x", type=int, required=True)
    mv.add_argument("--y", type=int, required=True)
    mv.add_argument("--space")
    mv.set_defaults(func=cmd_move)

    arr = sub.add_parser("arrange", help="Auto-arrange cards cleanly on the canvas")
    arr.add_argument("--space")
    arr.add_argument("--cols", type=int, default=2)
    arr.add_argument("--group-by", choices=("auto", "deps", "status", "type", "frame", "none"), default="auto")
    arr.add_argument("--archived", action="store_true", help="Arrange archived cards instead of active cards")
    arr.set_defaults(func=cmd_arrange)

    att = sub.add_parser("attach-image", help="Attach one or more image files alongside the space's canvas cards")
    att.add_argument("code", help="Card code (e.g. C-01)")
    att.add_argument("paths", nargs="+", help="One or more image file paths to copy into ~/.config/herdr-app/data/canvas/cards/<space>/refs/")
    att.add_argument("--mention", action="store_true", help="Append [imagem N] tag(s) to the card body")
    att.add_argument("--json", action="store_true")
    att.add_argument("--space")
    att.set_defaults(func=cmd_attach_image)

    arc = sub.add_parser("archive", help="Archive one or more cards")
    arc.add_argument("codes", nargs="+", help="Card code(s) to archive (e.g. C-01 C-02)")
    arc.add_argument("--space")
    arc.set_defaults(func=lambda a: cmd_archive(a, archived=True))

    unarc = sub.add_parser("unarchive", help="Restore one or more archived cards")
    unarc.add_argument("codes", nargs="+", help="Card code(s) to restore (e.g. C-01 C-02)")
    unarc.add_argument("--space")
    unarc.set_defaults(func=lambda a: cmd_archive(a, archived=False))

    rm = sub.add_parser("delete", help="Delete a card and prune its edges")
    rm.add_argument("code")
    rm.add_argument("--space")
    rm.set_defaults(func=cmd_delete)

    asg = sub.add_parser("assign", help="Link a card to an agent terminal (live status pill on the canvas)")
    asg.add_argument("code", help="Card code (e.g. C-01)")
    asg.add_argument("terminal", help="Terminal address (e.g. t7 or machine/t7; yours is $HC_TERMINAL_ID)")
    asg.add_argument("--label", help="Label stored with the link (default: the address)")
    asg.add_argument("--space")
    asg.set_defaults(func=cmd_assign)

    unasg = sub.add_parser("unassign", help="Remove the terminal link from a card")
    unasg.add_argument("code", help="Card code (e.g. C-01)")
    unasg.add_argument("--space")
    unasg.set_defaults(func=cmd_unassign)

    frs = sub.add_parser("frames", help="List named frames (card groups) in a space")
    frs.add_argument("--space", help="Space id or name (default: auto-detect)")
    frs.add_argument("--json", action="store_true")
    frs.set_defaults(func=cmd_frames)

    fr = sub.add_parser("frame", help="Create a named frame grouping one or more cards")
    fr.add_argument("codes", nargs="+", help="Card code(s) to group (space or comma separated, e.g. C-01 C-02)")
    fr.add_argument("--title", help="Frame title (default: Grupo N)")
    fr.add_argument("--color", help="Color name or theme key: accent, blue, green, purple, cyan, red (or ansi1..ansi6)")
    fr.add_argument("--space", help="Space id or name (default: auto-detect)")
    fr.add_argument("--json", action="store_true")
    fr.set_defaults(func=cmd_frame)

    fru = sub.add_parser("frame-update", help="Rename, recolor, or edit member cards of an existing frame")
    fru.add_argument("frame", help="Frame title or id")
    fru.add_argument("--title", help="New frame title")
    fru.add_argument("--color", help="New color: accent, blue, green, purple, cyan, red (or ansi1..ansi6)")
    fru.add_argument("--add", action="append", help="Card code(s) to add to the frame (comma-separated or repeatable)")
    fru.add_argument("--remove", action="append", help="Card code(s) to remove from the frame (comma-separated or repeatable)")
    fru.add_argument("--cards", action="append", help="Replace the frame's member cards with these code(s)")
    fru.add_argument("--space", help="Space id or name (default: auto-detect)")
    fru.add_argument("--json", action="store_true")
    fru.set_defaults(func=cmd_frame_update)

    unfr = sub.add_parser("unframe", help="Ungroup a frame without deleting its cards")
    unfr.add_argument("frame", help="Frame title or id")
    unfr.add_argument("--space", help="Space id or name (default: auto-detect)")
    unfr.set_defaults(func=cmd_unframe)

    rf = sub.add_parser("ref", help="Print the canonical card reference string")
    rf.add_argument("code")
    rf.add_argument("--space")
    rf.set_defaults(func=cmd_ref)

    return p


def cmd_bridge(args: argparse.Namespace) -> None:
    """Versioned transport for a remote panel; called under the CLI lock."""
    if not re.fullmatch(r"sp[a-zA-Z0-9_-]+", args.space_id):
        raise SystemExit("Invalid remote space id")
    if args.action in ("begin", "append", "discard") or (args.action == "put" and args.payload and args.payload.startswith("@")):
        token = args.payload[1:] if args.action == "put" else args.revision
        if not token or not re.fullmatch(r"[a-zA-Z0-9_-]{16,100}", token):
            raise SystemExit("Invalid transfer token")
        staging = APP_HOME / "data" / "canvas" / "staging"
        staging.mkdir(parents=True, exist_ok=True, mode=0o700)
        transfer = staging / token
        if args.action == "begin":
            with transfer.open("x", encoding="utf-8"):
                pass
            print('{"protocol": 1}')
            return
        if args.action == "append":
            if not transfer.is_file() or transfer.stat().st_size + len((args.payload or "").encode("utf-8")) > 8 * 1024 * 1024:
                raise SystemExit("Missing or oversized transfer")
            with transfer.open("a", encoding="utf-8") as out:
                out.write(args.payload or "")
            print('{"protocol": 1}')
            return
        if args.action == "discard":
            transfer.unlink(missing_ok=True)
            print('{"protocol": 1}')
            return
        args.payload = transfer.read_text(encoding="utf-8")
        transfer.unlink()
    space = {"id": args.space_id, "name": args.space_name or args.space_id,
             "folder": args.space_folder, "active": False}
    if args.action == "import":
        destination = board_path(space["id"])
        if args.revision != "missing" or destination.exists() or destination.is_symlink():
            print(json.dumps({"protocol": 1, "error": "conflict"}))
            return
        raw_bundle = sys.stdin.buffer.read(32 * 1024 * 1024 + 1)
        if len(raw_bundle) > 32 * 1024 * 1024:
            raise SystemExit("Migration bundle exceeds 32 MiB")
        bundle = json.loads(raw_bundle)
        board = bundle.get("board") if isinstance(bundle, dict) else None
        images = bundle.get("images") if isinstance(bundle, dict) else None
        if not isinstance(board, dict) or not isinstance(images, dict) or any(
                not isinstance(board.get(k), list) for k in ("cards", "edges", "frames")):
            raise SystemExit("Invalid migration bundle")
        cards = board["cards"]
        if any(not isinstance(c, dict) or not re.fullmatch(r"C-\d+", str(c.get("code", "")))
               or not isinstance(c.get("id"), str) or not c.get("id")
               or c.get("type") not in VALID_TYPES or c.get("status") not in VALID_STATUSES
               for c in cards):
            raise SystemExit("Invalid card in migration bundle")
        if len({c["id"] for c in cards}) != len(cards) or len({c["code"] for c in cards}) != len(cards):
            raise SystemExit("Duplicate cards in migration bundle")
        board["spaceId"] = space["id"]
        board["spaceName"] = space["name"]
        board["spaceSlug"] = f"{slugify(space['name'], 'space')}-{space_key(space['id'])}"
        target = CARDS_DIR / board["spaceSlug"]
        if target.exists() or target.is_symlink():
            raise SystemExit("Remote card directory already exists; no files were replaced")
        CARDS_DIR.mkdir(parents=True, exist_ok=True)
        staging = Path(tempfile.mkdtemp(prefix=".canvas-import-", dir=CARDS_DIR))
        moved = False
        try:
            for card in cards:
                for image in card.get("images") or []:
                    name = image.get("filename") if isinstance(image, dict) else None
                    if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_.-]+", name) or name in (".", "..") or name not in images:
                        raise SystemExit("Invalid image in migration bundle")
                    raw = base64.b64decode(images[name], validate=True)
                    if len(raw) > 5 * 1024 * 1024:
                        raise SystemExit("Migration image exceeds 5 MiB")
                    refs = staging / "refs"
                    refs.mkdir(exist_ok=True)
                    file = refs / name
                    if file.exists() and file.read_bytes() != raw:
                        raise SystemExit("Conflicting image filenames")
                    file.write_bytes(raw)
                    final = target / "refs" / name
                    image.update({"filename": name, "relPath": f"refs/{name}", "absPath": str(final),
                                  "previewPath": os.path.relpath(final, APP_HOME).replace(os.sep, "/")})
                (staging / f"{card['code']}.md").write_text(render_card_md(board, card, space), encoding="utf-8")
            # Reserve the destination exclusively; never replace an existing
            # directory even if it appeared after the initial check.
            target.mkdir()
            moved = True
            for child in staging.iterdir():
                os.rename(child, target / child.name)
            staging.rmdir()
            atomic_write_text(destination, json.dumps(board, indent=2, ensure_ascii=False) + "\n")
        except BaseException:
            shutil.rmtree(staging, ignore_errors=True)
            if moved:
                shutil.rmtree(target, ignore_errors=True)
            raise
        revision = hashlib.sha256(destination.read_bytes()).hexdigest()
        print(json.dumps({"protocol": 1, "revision": revision}))
        return
    if args.action in ("image", "image-store", "image-remove"):
        board = load_board(space)
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", board.get("spaceSlug", "")):
            raise SystemExit("Invalid board slug")
        if args.action == "image-store":
            token = args.revision or ""
            if not re.fullmatch(r"[a-zA-Z0-9_-]{16,100}", token):
                raise SystemExit("Invalid transfer token")
            meta = json.loads(args.payload or "{}")
            filename = meta.get("filename", "")
        else:
            filename = (args.payload if args.action == "image" else args.revision) or ""
        if not re.fullmatch(r"[a-zA-Z0-9_.-]+", filename) or filename in (".", ".."):
            raise SystemExit("Invalid image filename")
        path = CARDS_DIR / board["spaceSlug"] / "refs" / filename
        if args.action == "image-store":
            transfer = APP_HOME / "data" / "canvas" / "staging" / token
            try:
                data = base64.b64decode(transfer.read_bytes(), validate=True)
            finally:
                transfer.unlink(missing_ok=True)
            if len(data) > 5 * 1024 * 1024:
                raise SystemExit("Image exceeds 5 MiB")
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open("xb") as out:
                out.write(data)
            print(json.dumps({"protocol": 1, "image": {"num": int(meta["num"]), "filename": filename,
                "relPath": f"refs/{filename}", "absPath": str(path),
                "previewPath": os.path.relpath(path, APP_HOME).replace(os.sep, "/")}}))
            return
        if args.action == "image-remove":
            if any(im.get("filename") == filename for card in board["cards"] for im in card.get("images", []) if isinstance(im, dict)):
                raise SystemExit("Image is still referenced")
            path.unlink(missing_ok=True)
            print('{"protocol": 1}')
            return
    if args.action == "image":
        card = find_card(board, args.revision or "")
        if not card:
            raise SystemExit("Invalid image")
        if not any(im.get("filename") == filename for im in card.get("images", []) if isinstance(im, dict)):
            raise SystemExit("Image is not attached to the card")
        if not path.is_file() or path.stat().st_size > 5 * 1024 * 1024:
            raise SystemExit("Image missing or larger than 5 MiB")
        print(json.dumps({"protocol": 1, "data": base64.b64encode(path.read_bytes()).decode("ascii")}))
        return
    path = board_path(args.space_id)
    raw = path.read_bytes() if path.exists() else None
    revision = hashlib.sha256(raw).hexdigest() if raw is not None else "missing"
    if args.action == "get":
        print(json.dumps({"protocol": 1, "revision": revision, "appHome": display_path(APP_HOME),
                          "board": load_board(space)}, ensure_ascii=False))
        return
    if args.revision != revision:
        print(json.dumps({"protocol": 1, "error": "conflict", "revision": revision}))
        return
    if args.payload is None:
        raise SystemExit("Missing board payload")
    board = json.loads(args.payload)
    if not isinstance(board, dict) or any(not isinstance(board.get(k), list) for k in ("cards", "edges", "frames")):
        raise SystemExit("Invalid board")
    slug = board.get("spaceSlug")
    if not isinstance(slug, str) or not re.fullmatch(r"[a-zA-Z0-9_-]+", slug):
        raise SystemExit("Invalid board slug")
    for card in board["cards"]:
        if not isinstance(card, dict) or not re.fullmatch(r"C-\d+", str(card.get("code", ""))):
            raise SystemExit("Invalid card code")
    old_board = load_board(space)
    if raw is not None and board["spaceSlug"] != old_board["spaceSlug"]:
        raise SystemExit("Cannot change an existing board's slug")
    board["spaceId"] = space["id"]
    board["spaceName"] = space["name"]
    # Avoid overwriting a pending external Markdown edit when only the board's
    # viewport or an unrelated card changed.
    old_cards = {c.get("id"): c for c in old_board["cards"]}
    relations_changed = old_board.get("edges") != board.get("edges")
    def represented(card):
        return {key: value for key, value in card.items() if key not in {"x", "y", "z"}}
    touched = [card for card in board["cards"] if relations_changed
               or card.get("id") not in old_cards
               or represented(card) != represented(old_cards[card.get("id")])]
    def markdown_fields(card):
        return (card.get("type"), card.get("status"), card.get("priority") or "med",
                bool(card.get("archived")), card.get("title") or "Untitled",
                (card.get("body") or "").rstrip(), (card.get("agent") or {}).get("terminal"))
    for card in touched:
        previous = old_cards.get(card.get("id"))
        if previous is None:
            continue
        pending = copy.deepcopy(previous)
        import_markdown_edits(old_board, pending, {})
        before, external, proposed = map(markdown_fields, (previous, pending, card))
        if any(old != edited and new != edited for old, edited, new in zip(before, external, proposed)):
            print(json.dumps({"protocol": 1, "error": "markdown_conflict", "card": card["code"]}))
            return
    save_board_and_cards(board, space, touched)
    retained = {c["code"] for c in board["cards"]}
    for card in old_board["cards"]:
        if card.get("code") not in retained:
            card_md_path(old_board, card).unlink(missing_ok=True)
    revision = hashlib.sha256(path.read_bytes()).hexdigest()
    print(json.dumps({"protocol": 1, "revision": revision}))


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    # Serialize CLI read-modify-write operations with remote panel commits.
    lock_path = APP_HOME / "data" / "canvas" / ".lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    with lock_path.open("a+") as lock:
        if fcntl is not None:
            fcntl.flock(lock, fcntl.LOCK_EX)
        else:
            lock.seek(0)
            if not lock.read(1):
                lock.write("0")
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        args.func(args)


if __name__ == "__main__":
    main()
