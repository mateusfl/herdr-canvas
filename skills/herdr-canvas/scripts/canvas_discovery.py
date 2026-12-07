"""Locate the installed Canvas CLI, including from a remote Python process."""

import json
import os
import runpy
import shutil
import sys
import tempfile
from pathlib import Path


def installation_marker():
    return Path.home() / ".config" / "herdr-canvas" / "installation.json"


def registered_cli():
    try:
        payload = json.loads(installation_marker().read_text(encoding="utf-8"))
        return payload.get("cli") if isinstance(payload, dict) else None
    except (OSError, ValueError):
        return None


def register_cli(cli):
    marker = installation_marker()
    marker.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".installation-", suffix=".tmp", dir=marker.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump({"version": 1, "cli": os.path.abspath(cli)}, stream, ensure_ascii=False)
            stream.write("\n")
        os.replace(temporary, marker)
    finally:
        Path(temporary).unlink(missing_ok=True)


def unregister_cli(cli):
    if registered_cli() == os.path.abspath(cli):
        try:
            installation_marker().unlink(missing_ok=True)
        except OSError:
            pass


def find_cli():
    candidates = [os.environ.get("HERDR_CANVAS_CLI")]
    skills_dir = os.environ.get("HERDR_CANVAS_SKILLS_DIR")
    if skills_dir:
        candidates.append(str(Path(skills_dir) / "herdr-canvas" / "scripts" / "canvas_cli.py"))
    candidates.extend([
        registered_cli(),
        shutil.which("herdr-canvas"),
        str(Path.home() / ".local" / "bin" / "herdr-canvas"),
        str(Path.home() / ".agents" / "skills" / "herdr-canvas" / "scripts" / "canvas_cli.py"),
    ])
    for candidate in candidates:
        if isinstance(candidate, str) and candidate and Path(candidate).is_file():
            return candidate
    raise SystemExit("Herdr Canvas CLI não encontrada; reinstale no servidor ou configure HERDR_CANVAS_CLI.")


def main():
    if len(sys.argv) == 3 and sys.argv[1] == "--register":
        register_cli(sys.argv[2])
        return
    if len(sys.argv) == 3 and sys.argv[1] == "--unregister":
        unregister_cli(sys.argv[2])
        return
    if len(sys.argv) >= 3 and sys.argv[1] == "--app-home":
        os.environ["HERDR_APP_HOME"] = sys.argv[2]
        del sys.argv[1:3]
    runpy.run_path(find_cli(), run_name="__main__")


if __name__ == "__main__":
    main()
