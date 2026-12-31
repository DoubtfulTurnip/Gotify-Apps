#!/usr/bin/env python3
"""In-memory synthetic Gotify REST fixture for an isolated native emulator."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
import json

TOKEN = "fixture-client-token"
STAMP = "2026-12-30T00:00:00Z"
APPS = [
    {"id": 1, "name": "Backups", "description": "Synthetic backups", "image": "", "defaultPriority": 5},
    {"id": 2, "name": "Server health", "description": "Synthetic checks", "image": "", "defaultPriority": 8},
]
MESSAGES = [
    {"id": 102, "appid": 2, "title": "System healthy", "message": "All checks passed.", "priority": 8, "date": STAMP, "extras": {}},
    {"id": 101, "appid": 1, "title": "Backup complete", "message": "Read the [fixture report](https://example.com/report).",
     "priority": 5, "date": STAMP, "extras": {"client::display": {"contentType": "text/markdown"}}},
]

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        # Test-only in-memory event injection on loopback; not a Gotify write endpoint.
        if self.path != "/test/seed":
            return self.reply(404, {"error": "No fixture route"})
        if self.headers.get("X-Gotify-Key") != TOKEN:
            return self.reply(401, {"error": "Unauthenticated fixture client"})
        if not any(m["id"] == 104 for m in MESSAGES):
            MESSAGES[0:0] = [
                {"id": 104, "appid": 2, "title": "Fresh health notice", "message": "Synthetic check passed.", "priority": 8, "date": STAMP, "extras": {}},
                {"id": 103, "appid": 1, "title": "Fresh backup notice", "message": "Synthetic backup passed.", "priority": 5, "date": STAMP, "extras": {}},
            ]
        return self.reply(200, {"seeded": True})
    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == "/gotifyinfo":
            return self.reply(200, {"version": "3.0.0", "oidc": False, "register": False})
        if parsed.path == "/version":
            return self.reply(200, {"version": "3.0.0", "buildDate": STAMP, "commit": "fixture"})
        if parsed.path == "/health":
            return self.reply(200, {"health": "green"})
        # Gotify supports query token on websocket only; the fixture uses a header for REST.
        token = self.headers.get("X-Gotify-Key")
        if parsed.path == "/stream" and not token:
            token = parse_qs(parsed.query).get("token", [None])[0]
        if token != TOKEN:
            return self.reply(401, {"error": "Unauthenticated fixture client"})
        if parsed.path == "/current/user":
            return self.reply(200, {"id": 1, "name": "Fixture user", "admin": False, "createdAt": STAMP})
        if parsed.path == "/application":
            return self.reply(200, APPS)
        if parsed.path == "/stream":
            return self.reply(503, {"error": "Deliberately offline fixture stream"})
        if parsed.path == "/message" or parsed.path.startswith("/application/") and parsed.path.endswith("/message"):
            qs = parse_qs(parsed.query)
            since = int(qs.get("since", [0])[0])
            limit = min(100, int(qs.get("limit", [100])[0]))
            values = [m for m in MESSAGES if not since or m["id"] < since]
            if parsed.path.startswith("/application/"):
                app = int(parsed.path.split("/")[2])
                values = [m for m in values if m["appid"] == app]
            page = values[:limit]
            next_id = page[-1]["id"] if page else 0
            return self.reply(200, {
                "messages": page,
                "paging": {"limit": limit, "since": next_id, "size": len(page),
                           "next": f"/message?since={next_id}" if len(values) > limit else None}
            })
        return self.reply(404, {"error": "No fixture route"})

if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 18765), Handler).serve_forever()
