"""Serves api/instagram.py on http://127.0.0.1:3312 for `next dev` (Vercel runs it in production).

Usage: pip install -r requirements.txt && python scripts/dev-instagram.py
"""
import sys
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "api"))
from instagram import handler  # noqa: E402

if __name__ == "__main__":
    print("Instagram resolver on http://127.0.0.1:3312/api/instagram")
    ThreadingHTTPServer(("127.0.0.1", 3312), handler).serve_forever()
