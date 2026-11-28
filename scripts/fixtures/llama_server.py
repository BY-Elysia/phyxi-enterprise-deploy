#!/usr/bin/env python3
"""Loopback model fixture for protocol, deployment and gateway integration tests."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import time


class ModelHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, value, mime="application/json"):
        data = value.encode() if isinstance(value, str) else json.dumps(value).encode()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if capture and capture.with_suffix(".delay").exists():
            time.sleep(.7)
        self.send({"data": [{"id": model}]} if self.path == "/v1/models" else {"status": "ok"})

    def event(self, data):
        self.wfile.write(b"data: " + data + b"\n\n")
        self.wfile.flush()

    def stream(self, slow):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        if slow:
            for _ in range(7):
                self.event(b"tick")
                time.sleep(.25)
        elif os.environ.get("PHYXI_FIXTURE_STREAM_USAGE") == "1":
            for delta in [{"role": "assistant", "content": ""}, {"reasoning_content": "think"},
                          {"content": "workspace"}, {"content": " pong"}, {}]:
                choice = {"index": 0, "delta": delta, "finish_reason": None if delta else "length"}
                chunk = {"id": "fixture", "object": "chat.completion.chunk", "created": 1,
                         "model": model, "choices": [choice]}
                if not delta:
                    chunk["usage"] = {"prompt_tokens": 11, "completion_tokens": 3, "total_tokens": 14,
                                      "prompt_tokens_details": {"cached_tokens": 5}}
                self.event(json.dumps(chunk).encode())
                time.sleep(.05)
        else:
            self.event(json.dumps({"choices": [{"delta": {"content": "hello"}}]}).encode())
        self.event(b"[DONE]")

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if capture:
            capture.write_text(json.dumps(body))
        prompt = body["messages"][0]["content"]
        slow = prompt == "stream beyond idle timeout"
        if slow or body.get("stream"):
            self.stream(slow)
            return
        message = {"role": "assistant", "content": "" if Path(os.environ["PHYXI_BAD_RESPONSE"]).exists() else "hello"}
        if prompt == "test saved generation parameters":
            message["content"] = "x" * 70000
        if "negative indexing" in str(body["messages"]):
            message["content"] = "return xs[-1]"
        if body.get("tools"):
            assert body["tool_choice"] in ("none", "auto")
            if body["tool_choice"] == "none":
                message["content"] = "42"
            else:
                message.update(content=None, tool_calls=[{"id": "call-test", "type": "function",
                               "function": {"name": "get_test_value", "arguments": "{}"}}])
        elif isinstance(prompt, list):
            message["content"] = "red"
        self.send({"choices": [{"message": message, "finish_reason": "stop"}], "usage": {"completion_tokens": 1}})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--alias", required=True)
    parser.add_argument("--port", type=int, required=True)
    args, _ = parser.parse_known_args()
    model = args.alias
    capture = Path(os.environ["PHYXI_CAPTURE_REQUEST"]) if os.environ.get("PHYXI_CAPTURE_REQUEST") else None
    if model == "fixture-start-failure":
        raise SystemExit(7)
    ThreadingHTTPServer(("127.0.0.1", args.port), ModelHandler).serve_forever()
