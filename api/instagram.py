"""GET /api/instagram?url=<Reel link> -> JSON with direct media URLs, resolved by yt-dlp.

Runs as a Vercel Python function. The bytes themselves are streamed by the Next.js
route /api/media, which only fetches from Instagram's CDN hosts.
"""
import json
import re
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlparse

import yt_dlp

HOSTS = {"instagram.com", "www.instagram.com", "m.instagram.com"}
PATH = re.compile(r"^/(?:share/)?(?:[\w.]+/)?(?:p|reel|reels|tv)/[\w-]+/?$")
MAX_SECONDS = 15 * 60


class Problem(Exception):
    def __init__(self, message, status=422):
        super().__init__(message)
        self.status = status


def clean_link(value):
    try:
        url = urlparse(value.strip())
    except ValueError:
        url = None
    if not url or url.scheme not in ("http", "https") or url.hostname not in HOSTS or not PATH.match(url.path):
        raise Problem("Paste an Instagram Reel or video post link", 400)
    return f"https://www.instagram.com{url.path}"


def is_audio_only(fmt):
    return fmt.get("vcodec") == "none" and (fmt.get("acodec") or "none") != "none"


def resolve(link):
    options = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        # Only the Instagram extractor may run, so arbitrary URLs are never fetched.
        "allowed_extractors": ["Instagram.*"],
        # Progressive MP4 (H.264 + AAC) first: the browser decodes it fastest.
        "format": "b[ext=mp4][vcodec^=avc]/b[ext=mp4]/bv*[vcodec^=avc]+ba/bv*+ba/b",
    }
    try:
        with yt_dlp.YoutubeDL(options) as ydl:
            info = ydl.extract_info(link, download=False)
    except yt_dlp.utils.DownloadError as error:
        text = str(error).lower()
        if "login" in text or "rate" in text or "429" in text or "401" in text:
            raise Problem("Instagram asked this server to log in, so it would not share the Reel. "
                          "Use the Grab Reel button instead, or drop the video file here", 502)
        if "no video" in text or "there is no video" in text:
            raise Problem("That post has no video", 422)
        raise Problem("Instagram would not share this post. It may be private or deleted", 502)

    if info.get("_type") == "playlist":  # carousel post: take the first video
        entries = [entry for entry in info.get("entries") or [] if entry]
        if not entries:
            raise Problem("That post has no video", 422)
        info = entries[0]
    if (info.get("duration") or 0) > MAX_SECONDS:
        raise Problem("That video is over 15 minutes long", 422)

    chosen = info.get("requested_formats") or [info]
    video = next((f for f in chosen if f.get("vcodec") != "none"), chosen[0])
    audio = next((f for f in chosen if is_audio_only(f)), None)
    if audio is None:  # spare audio track in case the progressive file is silent
        spares = [f for f in info.get("formats") or [] if is_audio_only(f)]
        audio = spares[-1] if spares else None
    if not video.get("url"):
        raise Problem("Instagram did not return a video file", 502)
    return {
        "id": info.get("id"),
        "title": (info.get("title") or "Instagram Reel")[:120],
        "duration": info.get("duration"),
        "video": video["url"],
        "audio": audio.get("url") if audio else None,
        "audioIsSpare": bool(audio) and audio not in chosen,
    }


class handler(BaseHTTPRequestHandler):
    def do_GET(self):
        query = parse_qs(urlparse(self.path).query)
        try:
            body, status = resolve(clean_link((query.get("url") or [""])[0])), 200
        except Problem as problem:
            body, status = {"error": str(problem)}, problem.status
        except Exception:  # noqa: BLE001 - never leak internals to the client
            body, status = {"error": "Could not reach Instagram. Try again"}, 502
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
