"""Prepare the detached Canvas window and write files across app homes."""

import argparse
import json
import os
import shutil
from pathlib import Path


MOD_FILES = {".js", ".py", ".sh", ".applescript", ".svg", ".json"}


def read_json_object(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def mirror_window_settings(primary_home, popout_home, layout_file):
    for name in ("settings.json", "themes"):
        source = primary_home / name
        target = popout_home / name
        if not source.exists():
            continue
        if target.is_symlink():
            if target.readlink() == source:
                continue
            target.unlink()
        if not target.exists():
            target.symlink_to(source, target_is_directory=source.is_dir())

    # Suppress duplicate first-run and update messages in the detached window.
    for name in ("seen.json", "update-notes.json"):
        source = primary_home / name
        if source.is_file():
            shutil.copy2(source, popout_home / name)

    shared = read_json_object(primary_home / "shared.json")
    active_layout = shared.get("layout")
    if not isinstance(active_layout, str) or not active_layout:
        active_layout = "main"
    primary_state = primary_home / "layouts" / ".state" / f"{active_layout}.json"
    theme = read_json_object(primary_state).get("theme")
    if isinstance(theme, dict):
        state_path = layout_file.parent / ".state" / layout_file.name
        try:
            state_path.parent.mkdir(exist_ok=True)
            state = read_json_object(state_path)
            state["theme"] = theme
            state_path.write_text(json.dumps(state, indent=2) + "\n", encoding="utf-8")
        except OSError:
            pass


def prepare_window(primary_home, popout_home, layout_name):
    # The installer can use a custom directory name for the Canvas mod.
    mod_name = Path(__file__).parent.name
    source_mod = primary_home / "mods" / mod_name
    target_mod = popout_home / "mods" / mod_name
    layout_file = popout_home / "layouts" / f"{layout_name}.json"
    layout_file.parent.mkdir(parents=True, exist_ok=True)
    target_mod.mkdir(parents=True, exist_ok=True)
    layout = {
        "id": "root",
        "type": "column",
        "children": [
            {
                "id": "canvas",
                "type": "block",
                "content": {
                    "mod": mod_name,
                    "props": {"detached": True, "primaryHome": str(primary_home)},
                },
            }
        ],
        "background": "canvas",
        "titlebar": "system",
    }
    layout_file.write_text(json.dumps(layout, indent=2) + "\n", encoding="utf-8")

    shared_path = popout_home / "shared.json"
    shared = read_json_object(shared_path)
    shared.update({"layout": layout_name, "frame.welcomed": "skipped"})
    shared_path.write_text(json.dumps(shared), encoding="utf-8")
    mirror_window_settings(primary_home, popout_home, layout_file)

    # Keep real copies so Herdr can watch the mod and resolve its resources.
    if source_mod.is_dir():
        for source in source_mod.iterdir():
            if source.suffix in MOD_FILES and source.is_file():
                shutil.copy2(source, target_mod / source.name)


def remove_temporary_file(path):
    try:
        path.unlink(missing_ok=True)
    except OSError:
        pass


def copy_atomic(source, destination):
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(f"{destination.name}.tmp.{os.getpid()}")
    try:
        shutil.copyfile(source, temporary)
        os.replace(temporary, destination)
    finally:
        remove_temporary_file(temporary)


def move_atomic(source, destination):
    try:
        copy_atomic(source, destination)
    finally:
        remove_temporary_file(source)


def main():
    parser = argparse.ArgumentParser()
    subcommands = parser.add_subparsers(dest="action", required=True)
    prepare = subcommands.add_parser("prepare")
    prepare.add_argument("primary_home", type=Path)
    prepare.add_argument("popout_home", type=Path)
    prepare.add_argument("layout_name")
    for action in ("copy", "move"):
        transfer = subcommands.add_parser(action)
        transfer.add_argument("source", type=Path)
        transfer.add_argument("destination", type=Path)
    for action in ("mkdir", "unlink"):
        subcommands.add_parser(action).add_argument("path", type=Path)

    args = parser.parse_args()
    if args.action == "prepare":
        prepare_window(args.primary_home, args.popout_home, args.layout_name)
    elif args.action == "copy":
        copy_atomic(args.source, args.destination)
    elif args.action == "move":
        move_atomic(args.source, args.destination)
    elif args.action == "mkdir":
        args.path.mkdir(parents=True, exist_ok=True)
    else:
        args.path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
