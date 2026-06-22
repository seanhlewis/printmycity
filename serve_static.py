"""
Tiny static file server WITH HTTP range support — for previewing the exported
static site locally (the stdlib http.server does NOT support range, which the
FlatGeobuf bbox queries require).

    python serve_static.py            # serves ./out on :8080
    python serve_static.py public 3000

Production hosts (S3, Cloudflare, Netlify, Vercel, nginx) support range natively;
this is only for local testing.
"""
import os
import re
import sys
from http.server import HTTPServer, SimpleHTTPRequestHandler


class RangeHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Access-Control-Allow-Origin", "*")
        super().end_headers()

    def send_head(self):
        rng = self.headers.get("Range")
        if not rng:
            return super().send_head()
        path = self.translate_path(self.path)
        if not os.path.isfile(path):
            return super().send_head()
        m = re.match(r"bytes=(\d+)-(\d*)", rng)
        if not m:
            return super().send_head()
        size = os.path.getsize(path)
        start = int(m.group(1))
        end = int(m.group(2)) if m.group(2) else size - 1
        end = min(end, size - 1)
        length = end - start + 1
        f = open(path, "rb")
        f.seek(start)
        self.send_response(206)
        ctype = self.guess_type(path)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(length))
        self.end_headers()
        # hand back a limited reader
        self._range_remaining = length
        return _LimitedFile(f, length)


class _LimitedFile:
    def __init__(self, f, length):
        self.f = f
        self.remaining = length

    def read(self, n=-1):
        if self.remaining <= 0:
            return b""
        if n < 0 or n > self.remaining:
            n = self.remaining
        data = self.f.read(n)
        self.remaining -= len(data)
        return data

    def close(self):
        self.f.close()


if __name__ == "__main__":
    directory = sys.argv[1] if len(sys.argv) > 1 else "out"
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 8080
    os.chdir(directory)
    print(f"Serving {directory!r} with range support on http://127.0.0.1:{port}")
    HTTPServer(("127.0.0.1", port), RangeHandler).serve_forever()
