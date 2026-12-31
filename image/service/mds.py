"""MikroDash Storage API (docs/API.md) on 127.0.0.1:3924, behind Caddy.
usage: mds.py init   - first start / migration, writes the copyparty config
       mds.py serve"""
import contextlib
import hmac
import json
import os
import shutil
import sys
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from store import ADMIN, BACKUP, Err, Store, hash_pw, log

COOKIE_AGE = 30 * 24 * 3600

store = Store()
failed = {}  # user -> times of wrong old passwords


def view_me(user):
    u = store.state["users"][user]
    if user == ADMIN:
        names = store.folder_names()
    elif user == "bak":
        names = [BACKUP]
    else:
        names = u["folders"]
    return {"name": user, "admin": user == ADMIN, "folders": [store.folder(n) for n in names]}


def view_users():
    return {"users": [{"name": n, "admin": n == ADMIN, "disabled": u["disabled"],
                       "folders": [BACKUP] if n == "bak" else u["folders"]}
                      for n, u in sorted(store.state["users"].items())]}


def change_password(user, body):
    now = time.time()
    recent = failed[user] = [t for t in failed.get(user, []) if now - t < 600]
    old = body.get("old")
    stored = store.state["users"][user]["hash"]
    if (len(recent) >= 5 or not isinstance(old, str) or len(old) > 64
            or not hmac.compare_digest(hash_pw(store.state["salt"], user, old), stored)):
        recent.append(now)
        raise Err("bad_password")
    sid = store.change_own_password(user, body.get("new"))
    if not sid:
        raise Err("server")
    return sid


def set_cookie(value, age):
    return "cppws=%s; Path=/; Max-Age=%d; HttpOnly; Secure; SameSite=Strict" % (value, age)


def route(method, path, user, body):
    """-> (status, json, Set-Cookie or None)"""
    admin = user == ADMIN
    parts = path.split("/")[2:]
    head, arg = parts[0], urllib.parse.unquote(parts[1]) if len(parts) == 2 else None
    if len(parts) > 2:
        raise Err("not_found")

    if arg is None:
        if (method, head) == ("GET", "me"):
            return 200, view_me(user), None
        if (method, head) == ("POST", "logout"):
            return 200, {}, set_cookie("x", 0)
        if (method, head) == ("POST", "password"):
            return 200, {}, set_cookie(change_password(user, body), COOKIE_AGE)
        if (method, head) == ("GET", "shares"):
            return 200, {"shares": [s for s in store.shares() if admin or s["owner"] == user]}, None
    elif (method, head) == ("DELETE", "shares"):
        share = next((s for s in store.shares() if s["key"] == arg), None)
        # someone else's link looks the same as a missing one
        if not share or not (admin or share["owner"] == user):
            raise Err("not_found")
        store.delete_share(arg)
        return 200, {}, None

    if head not in ("users", "folders", "status"):
        raise Err("not_found")
    if not admin:
        raise Err("forbidden")
    if head == "status" and method == "GET" and arg is None:
        du = shutil.disk_usage(os.environ.get("MDS_W", "/w"))
        return 200, {"disk": {"total": du.total, "free": du.free}, "domain": os.environ.get("DOMAIN", ""),
                     "version": os.environ.get("MDS_VERSION", "dev")}, None
    if head == "users":
        if arg is None and method == "GET":
            return 200, view_users(), None
        if arg is None and method == "POST":
            store.create_user(body.get("name"), body.get("password"), body.get("folders", []))
            return 201, {}, None
        if arg is not None and method == "PATCH":
            store.update_user(arg, body)
            return 200, {}, None
        if arg is not None and method == "DELETE":
            store.delete_user(arg)
            return 200, {}, None
    if head == "folders":
        if arg is None and method == "GET":
            return 200, {"folders": store.folders()}, None
        if arg is None and method == "POST":
            store.create_folder(body.get("name"), body.get("quota"))
            return 201, {}, None
        if arg is not None and method == "PATCH":
            store.update_folder(arg, body)
            return 200, {}, None
        if arg is not None and method == "DELETE":
            store.delete_folder(arg)
            return 200, {}, None
    raise Err("not_found")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 60

    def log_message(self, fmt, *args):
        pass

    def handle_api(self):
        cookie = None
        try:
            status, reply, cookie = self.dispatch()
        except Err as ex:
            status, reply = ex.status, {"error": ex.code}
        except Exception as ex:
            # never the request body: it may hold passwords
            log("error in %s %s: %s: %s" % (self.command, self.path, type(ex).__name__, ex))
            status, reply = 500, {"error": "server"}
        data = json.dumps(reply, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        if self.close_connection:
            self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def dispatch(self):
        # read the body before anything can fail, or keep-alive would desync
        size = self.headers.get("Content-Length", "0")
        if self.headers.get("Transfer-Encoding") or not size.isdigit() or int(size) > 65536:
            self.close_connection = True
            raise Err("bad_request")
        raw = self.rfile.read(int(size))

        path = self.path.split("?")[0]
        if not path.startswith("/api/"):
            raise Err("not_found")
        cookies = dict(c.strip().split("=", 1) for c in self.headers.get("Cookie", "").split(";") if "=" in c)
        sid = cookies.get("cppws")
        user = sid and store.session_user(sid)
        if not user:
            raise Err("auth")

        body = {}
        if self.command != "GET":
            origin = self.headers.get("Origin")
            if self.headers.get("X-MDS") != "1" or (
                    origin and urllib.parse.urlsplit(origin).netloc.lower() != self.headers.get("Host", "").lower()):
                raise Err("forbidden")
            if raw:
                try:
                    body = json.loads(raw)
                except ValueError:
                    raise Err("bad_request")
                if not isinstance(body, dict):
                    raise Err("bad_request")
        # reads do not wait for changes: the state is replaced, never edited
        with contextlib.nullcontext() if self.command == "GET" else store.lock:
            # checked again: the user may have been revoked while this request waited
            if not store.session_user(sid):
                raise Err("auth")
            return route(self.command, path, user, body)

    do_GET = do_POST = do_PATCH = do_DELETE = handle_api


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "serve"
    if cmd == "init":
        store.init()
        return
    store.state = store.load()
    if store.state is None:
        raise SystemExit("mds: run `mds.py init` first")
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("MDS_PORT", "3924"))), Handler).serve_forever()


if __name__ == "__main__":
    main()
