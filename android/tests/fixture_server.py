#!/usr/bin/env python3
"""Two isolated synthetic Gotify servers with REST and live WebSockets."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit, parse_qs
import base64
import hashlib
import json
import queue
import struct
import threading

STAMP = "2026-12-30T00:00:00Z"


def message(id_, app, title, body, priority=5, extras=None):
    return {"id": id_, "appid": app, "title": title, "message": body,
            "priority": priority, "date": STAMP, "extras": extras or {}}


class Fixture:
    def __init__(self, token, label="", live=False):
        self.token = token
        self.label = label
        self.live = live
        prefix = f"{label} " if label else ""
        self.apps = [
            {"id": 1, "name": prefix + "Backups", "description": "Synthetic backups", "image": "", "defaultPriority": 5},
            {"id": 2, "name": prefix + "Server health", "description": "Synthetic checks", "image": "", "defaultPriority": 8},
        ]
        self.messages = [
            message(102, 2, prefix + "System healthy", "All checks passed.", 8),
            message(101, 1, prefix + "Backup complete", "Read the [fixture report](https://example.com/report).",
                    extras={"client::display": {"contentType": "text/markdown"}}),
        ]
        self.clients = set()
        self.lock = threading.Lock()

    def inject(self, values, live=False):
        with self.lock:
            for msg in values:
                if any(m["id"] == msg["id"] for m in self.messages):
                    continue
                self.messages.insert(0, msg)
                if live:
                    for client in self.clients:
                        client.put(msg)
                        client.put(msg)  # duplicate frame must not double-count


def frame(value, opcode=1):
    data = json.dumps(value).encode() if opcode == 1 else value
    n = len(data)
    header = bytes([0x80 | opcode, n]) if n < 126 else bytes([0x80 | opcode, 126]) + struct.pack("!H", n)
    return header + data


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    @property
    def fixture(self):
        return self.server.fixture

    def log_message(self, *_):
        pass

    def reply(self, code, payload):
        body = json.dumps(payload).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def stream(self):
        if not self.fixture.live:
            return self.reply(503, {"error": "Deliberately offline fixture stream"})
        key = self.headers.get("Sec-WebSocket-Key")
        if not key or self.headers.get("Upgrade", "").lower() != "websocket":
            return self.reply(400, {"error": "Expected WebSocket upgrade"})
        accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        pending = queue.Queue()
        with self.fixture.lock:
            self.fixture.clients.add(pending)
        try:
            self.send_response(101)
            self.send_header("Upgrade", "websocket")
            self.send_header("Connection", "Upgrade")
            self.send_header("Sec-WebSocket-Accept", accept)
            self.end_headers()
            self.close_connection = True
            while self.fixture.live:
                try:
                    msg = pending.get(timeout=2)
                except queue.Empty:
                    self.wfile.write(frame(b"fixture", 9))  # detect disconnected clients
                    continue
                self.wfile.write(frame(msg))
        except OSError:
            pass
        finally:
            with self.fixture.lock:
                self.fixture.clients.discard(pending)

    def do_POST(self):
        if self.path not in ("/test/seed", "/test/enable", "/test/live", "/test/pause", "/test/idle"):
            return self.reply(404, {"error": "No fixture route"})
        if self.headers.get("X-Gotify-Key") != self.fixture.token:
            return self.reply(401, {"error": "Unauthenticated fixture client"})
        if self.path == "/test/enable":
            self.fixture.live = True
        elif self.path == "/test/pause":
            self.fixture.live = False
        elif self.path == "/test/idle":
            self.fixture.inject([
                message(106, 1, f"{self.fixture.label or 'First'} idle backup", "Synthetic offline backup."),
                message(107, 2, f"{self.fixture.label or 'First'} idle health", "Synthetic offline health."),
            ])
        elif self.path == "/test/live":
            self.fixture.inject([message(105, 1, f"{self.fixture.label or 'First'} live notification",
                                         "Synthetic live message.")], live=True)
        else:
            self.fixture.inject([
                message(103, 1, "Fresh backup notice", "Synthetic backup passed."),
                message(104, 2, "Fresh health notice", "Synthetic check passed.", 8),
            ])
        return self.reply(200, {"seeded": True})

    def do_GET(self):
        parsed = urlsplit(self.path)
        if parsed.path == "/gotifyinfo":
            return self.reply(200, {"version": "3.0.0", "oidc": False, "register": False})
        if parsed.path == "/version":
            return self.reply(200, {"version": "3.0.0", "buildDate": STAMP, "commit": "fixture"})
        if parsed.path == "/health":
            return self.reply(200, {"health": "green"})
        token = self.headers.get("X-Gotify-Key")
        if parsed.path == "/stream" and not token:
            token = parse_qs(parsed.query).get("token", [None])[0]
        if token != self.fixture.token:
            return self.reply(401, {"error": "Unauthenticated fixture client"})
        if parsed.path == "/current/user":
            return self.reply(200, {"id": 1, "name": "Fixture user", "admin": False, "createdAt": STAMP})
        if parsed.path == "/application":
            return self.reply(200, self.fixture.apps)
        if parsed.path == "/stream":
            return self.stream()
        if parsed.path == "/message" or parsed.path.startswith("/application/") and parsed.path.endswith("/message"):
            qs = parse_qs(parsed.query)
            since = int(qs.get("since", [0])[0])
            limit = min(100, int(qs.get("limit", [100])[0]))
            with self.fixture.lock:
                values = [m for m in self.fixture.messages if not since or m["id"] < since]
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
    first = ThreadingHTTPServer(("127.0.0.1", 18765), Handler)
    first.fixture = Fixture("fixture-client-token")
    second = ThreadingHTTPServer(("127.0.0.1", 18766), Handler)
    second.fixture = Fixture("second-fixture-token", "Second", live=True)
    threading.Thread(target=second.serve_forever, daemon=True).start()
    first.serve_forever()
