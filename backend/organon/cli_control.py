"""Minimal local CLI bridge (`organon-ui`) for controlling Organon UI from terminal."""

from __future__ import annotations

import argparse
import os
import sys

import httpx


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="organon-ui",
        description="Send UI navigation/highlight commands to a running Organon instance.",
    )
    parser.add_argument(
        "--api-url",
        default=os.environ.get("ORGANON_API_URL", "http://127.0.0.1:8765"),
        help="Organon server base URL",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_ch = sub.add_parser("open-chapter", help="Open a chapter tab in Organon")
    p_ch.add_argument("chapter_id")

    p_html = sub.add_parser("open-html", help="Open an HTML preview tab in Organon")
    p_html.add_argument("course_id")
    p_html.add_argument("filename")

    p_hl = sub.add_parser("highlight", help="Scroll to and highlight a chapter block")
    p_hl.add_argument("chapter_id")
    p_hl.add_argument("block_id")

    args = parser.parse_args(argv)
    payload: dict[str, object]
    if args.command == "open-chapter":
        payload = {"action": "open_chapter", "payload": {"chapter_id": args.chapter_id}}
    elif args.command == "open-html":
        payload = {
            "action": "open_html",
            "payload": {"course_id": args.course_id, "filename": args.filename},
        }
    else:
        payload = {
            "action": "highlight_block",
            "payload": {"chapter_id": args.chapter_id, "block_id": args.block_id},
        }

    url = f"{args.api_url.rstrip('/')}/api/ui/command"
    try:
        resp = httpx.post(url, json=payload, timeout=5.0)
        resp.raise_for_status()
        print(f"OK: {args.command}")
        return 0
    except Exception as exc:
        print(f"organon-ui error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
