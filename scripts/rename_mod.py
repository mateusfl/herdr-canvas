"""Adapt the installed desktop mod references to its chosen name."""

import sys
from pathlib import Path


def rename_mod(directory, name):
    for path in directory.glob("*.js"):
        source = path.read_text(encoding="utf-8")
        source = source.replace("mods/canvas/", f"mods/{name}/")
        source = source.replace('mod: "canvas"', f'mod: "{name}"')
        source = source.replace('"mods", "canvas"', f'"mods", "{name}"')
        source = source.replace('"mod": "canvas"', f'"mod": "{name}"')
        path.write_text(source, encoding="utf-8")


if __name__ == "__main__":
    rename_mod(Path(sys.argv[1]), sys.argv[2])
