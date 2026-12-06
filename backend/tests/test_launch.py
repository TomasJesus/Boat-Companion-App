"""Desktop start (app/launch.py): finding the frontend, choosing the port."""

import json
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

import pytest

from app import launch


def serve(body: dict) -> HTTPServer:
    """A tiny HTTP server on a free port answering every GET with `body`."""
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            data = json.dumps(body).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args: object) -> None:
            pass

    server = HTTPServer((launch.HOST, 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def free_port() -> int:
    with socket.socket() as s:
        s.bind((launch.HOST, 0))
        return s.getsockname()[1]


def test_a_free_port_is_free():
    assert launch.port_state(free_port()) == "free"


def test_this_app_is_recognised_and_reused():
    server = serve({"app": "0.1.0", "proto": 1, "link": {}})
    try:
        port = server.server_address[1]
        assert launch.port_state(port) == "ours"
        assert launch.choose_port(port) == (port, True)
    finally:
        server.shutdown()


def test_another_program_on_the_port_is_skipped():
    server = serve({"hello": "not us"})
    try:
        port = server.server_address[1]
        assert launch.port_state(port) == "other"
        chosen, running = launch.choose_port(port)
        assert chosen > port and not running
    finally:
        server.shutdown()


def test_the_frontend_is_found_from_source_and_in_the_bundle(monkeypatch, tmp_path):
    assert launch.frontend_dist() == Path(__file__).resolve().parents[2] / "frontend" / "dist"
    monkeypatch.setattr("sys._MEIPASS", str(tmp_path), raising=False)
    assert launch.frontend_dist() == tmp_path / "frontend"
