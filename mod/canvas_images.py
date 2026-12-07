#!/usr/bin/env python3
"""Clipboard & file image helper for Herdr Canvas cards.

Saves images directly alongside each space's Markdown cards under
`~/.config/herdr-app/data/canvas/cards/<spaceSlug>/refs/`, so projects stay
completely clean (no gitignore needed) and GPUI's `image(previewPath)` loads
the exact same file without duplicating previews.
"""

import argparse
import base64
import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

MIME_EXTS = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/webp", "webp"),
    ("image/gif", "gif"),
    ("image/bmp", "bmp"),
]

ALLOWED_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg"}
MAX_TRANSFER_IMAGE_BYTES = 5 * 1024 * 1024


def emit(payload: dict, code: int = 0) -> None:
    print(json.dumps(payload, ensure_ascii=False))
    raise SystemExit(code)


def resolve_refs_dir(app_home: Path, space_slug: str) -> Path:
    refs_dir = app_home / "data" / "canvas" / "cards" / space_slug / "refs"
    refs_dir.mkdir(parents=True, exist_ok=True)
    return refs_dir


def read_clipboard_image() -> tuple[bytes | None, str | None, str | None]:
    # 1. Wayland via wl-paste
    if shutil.which("wl-paste") and os.environ.get("WAYLAND_DISPLAY"):
        try:
            listed = subprocess.run(
                ["wl-paste", "--list-types"],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            types = [ln.strip() for ln in (listed.stdout or "").splitlines() if ln.strip()]
            for mime, ext in MIME_EXTS:
                if mime in types:
                    data = subprocess.run(
                        ["wl-paste", "--type", mime, "--no-newline"],
                        capture_output=True,
                        timeout=5,
                        check=False,
                    )
                    if data.returncode == 0 and data.stdout:
                        return data.stdout, ext, None
            if "text/uri-list" in types:
                uri_res = subprocess.run(
                    ["wl-paste", "--type", "text/uri-list", "--no-newline"],
                    capture_output=True,
                    text=True,
                    timeout=3,
                    check=False,
                )
                for line in (uri_res.stdout or "").splitlines():
                    line = line.strip()
                    if line.startswith("file://"):
                        from urllib.parse import unquote
                        p = Path(unquote(line[7:]))
                        if p.is_file() and p.suffix.lower() in ALLOWED_EXTS:
                            return p.read_bytes(), p.suffix.lstrip(".").lower(), None
        except Exception as exc:
            return None, None, f"Falha ao ler clipboard Wayland: {exc}"

    # 2. X11 via xclip
    if shutil.which("xclip") and os.environ.get("DISPLAY"):
        try:
            listed = subprocess.run(
                ["xclip", "-selection", "clipboard", "-t", "TARGETS", "-o"],
                capture_output=True,
                text=True,
                timeout=3,
                check=False,
            )
            types = [ln.strip() for ln in (listed.stdout or "").splitlines() if ln.strip()]
            for mime, ext in MIME_EXTS:
                if mime in types:
                    data = subprocess.run(
                        ["xclip", "-selection", "clipboard", "-t", mime, "-o"],
                        capture_output=True,
                        timeout=5,
                        check=False,
                    )
                    if data.returncode == 0 and data.stdout:
                        return data.stdout, ext, None
        except Exception as exc:
            return None, None, f"Falha ao ler clipboard X11: {exc}"

    # 3. macOS via pngpaste or osascript
    if sys.platform == "darwin":
        if shutil.which("pngpaste"):
            try:
                data = subprocess.run(["pngpaste", "-"], capture_output=True, timeout=5, check=False)
                if data.returncode == 0 and data.stdout:
                    return data.stdout, "png", None
            except Exception:
                pass
        if shutil.which("osascript"):
            try:
                script = Path(__file__).resolve().with_name("canvas_clipboard.applescript")
                with tempfile.TemporaryDirectory() as directory:
                    target = Path(directory) / "clipboard.png"
                    target.touch()
                    res = subprocess.run(
                        ["osascript", str(script), str(target)], capture_output=True, timeout=5, check=False
                    )
                    if res.returncode == 0 and target.is_file():
                        raw = target.read_bytes()
                        if raw:
                            return raw, "png", None
            except Exception as exc:
                return None, None, f"Falha ao ler clipboard macOS: {exc}"

    return None, None, "Nenhuma imagem encontrada na área de transferência."


def build_filename(prefix: str, num: int, ext: str) -> str:
    safe_prefix = "".join(ch if ch.isalnum() or ch in ("-", "_") else "-" for ch in (prefix or "card").lower()).strip("-") or "card"
    token = secrets.token_hex(2)
    clean_ext = ext.lstrip(".").lower() or "png"
    return f"{safe_prefix}-img-{num}-{token}.{clean_ext}"


def make_entry(num: int, filename: str, refs_dir: Path, app_home: Path) -> dict:
    abs_path = refs_dir / filename
    preview_rel = os.path.relpath(abs_path, app_home).replace(os.sep, "/")
    return {
        "num": num,
        "filename": filename,
        "relPath": f"refs/{filename}",
        "absPath": str(abs_path),
        "previewPath": preview_rel,
    }


def cmd_paste(args: argparse.Namespace) -> None:
    app_home = Path(args.app_home)
    raw, ext, err = read_clipboard_image()
    if not raw or not ext:
        emit({"ok": False, "error": err or "Nenhuma imagem na área de transferência."})
    refs_dir = resolve_refs_dir(app_home, args.space_slug)
    filename = build_filename(args.prefix, args.num, ext)
    (refs_dir / filename).write_bytes(raw)
    entry = make_entry(args.num, filename, refs_dir, app_home)
    emit({"ok": True, "image": entry})


def cmd_attach(args: argparse.Namespace) -> None:
    app_home = Path(args.app_home)
    refs_dir = resolve_refs_dir(app_home, args.space_slug)
    attached = []
    errors = []
    next_num = args.num
    for raw_path in args.paths:
        src = Path(raw_path).expanduser()
        if not src.is_file():
            errors.append(f"Arquivo não encontrado: {raw_path}")
            continue
        ext = src.suffix.lower()
        if ext not in ALLOWED_EXTS:
            errors.append(f"Formato não suportado: {src.name}")
            continue
        filename = build_filename(args.prefix, next_num, ext.lstrip("."))
        shutil.copy2(src, refs_dir / filename)
        attached.append(make_entry(next_num, filename, refs_dir, app_home))
        next_num += 1
    emit({"ok": len(attached) > 0, "images": attached, "errors": errors})


def cmd_sync_preview(args: argparse.Namespace) -> None:
    app_home = Path(args.app_home)
    refs_dir = resolve_refs_dir(app_home, args.space_slug)
    dst = refs_dir / args.filename
    src = Path(args.src).expanduser()
    if src.is_file() and os.path.realpath(src) != os.path.realpath(dst):
        if not dst.is_file() or src.stat().st_mtime > dst.stat().st_mtime:
            shutil.copy2(src, dst)
    preview_rel = os.path.relpath(dst, app_home).replace(os.sep, "/")
    emit({"ok": dst.is_file(), "previewPath": preview_rel})


def cmd_encode(args: argparse.Namespace) -> None:
    with args.source.open("rb") as stream:
        data = stream.read(MAX_TRANSFER_IMAGE_BYTES + 1)
    if len(data) > MAX_TRANSFER_IMAGE_BYTES:
        raise SystemExit("Image exceeds 5 MiB")
    print(base64.b64encode(data).decode("ascii"))


def cmd_decode(args: argparse.Namespace) -> None:
    data = base64.b64decode(args.source.read_bytes(), validate=True)
    fd, temporary = tempfile.mkstemp(dir=args.destination.parent)
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)
        os.replace(temporary, args.destination)
        args.source.unlink()
    finally:
        Path(temporary).unlink(missing_ok=True)


def main() -> None:
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest="cmd", required=True)

    cp = sub.add_parser("paste")
    cp.add_argument("--app-home", required=True)
    cp.add_argument("--space-slug", required=True)
    cp.add_argument("--space-folder", default="")
    cp.add_argument("--prefix", default="card")
    cp.add_argument("--num", type=int, default=1)
    cp.set_defaults(func=cmd_paste)

    ca = sub.add_parser("attach")
    ca.add_argument("--app-home", required=True)
    ca.add_argument("--space-slug", required=True)
    ca.add_argument("--space-folder", default="")
    ca.add_argument("--prefix", default="card")
    ca.add_argument("--num", type=int, default=1)
    ca.add_argument("paths", nargs="+")
    ca.set_defaults(func=cmd_attach)

    cs = sub.add_parser("sync-preview")
    cs.add_argument("--app-home", required=True)
    cs.add_argument("--space-slug", required=True)
    cs.add_argument("--src", required=True)
    cs.add_argument("--filename", required=True)
    cs.set_defaults(func=cmd_sync_preview)

    encode = sub.add_parser("encode")
    encode.add_argument("source", type=Path)
    encode.set_defaults(func=cmd_encode)

    decode = sub.add_parser("decode")
    decode.add_argument("source", type=Path)
    decode.add_argument("destination", type=Path)
    decode.set_defaults(func=cmd_decode)

    args = p.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
