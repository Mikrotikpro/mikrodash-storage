"""Service + real copyparty, without Caddy:  .venv/Scripts/python tests/api_test.py
Uses image/copyparty.conf with only the paths and the port replaced."""
import base64
import hashlib
import itertools
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import traceback
import unicodedata
import urllib.parse as up
import http.client
from pathlib import Path

sys.dont_write_bytecode = True
REPO = Path(__file__).resolve().parent.parent
SERVICE = REPO / "image" / "service"
sys.path.insert(0, str(SERVICE))
from store import retry

RUN = Path(tempfile.mkdtemp(prefix="mds-test-"))
CFG, W = RUN / "cfg", RUN / "w"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


CP_PORT, API_PORT = free_port(), free_port()
ENV = dict(os.environ, MDS_CFG=str(CFG), MDS_W=str(W), MDS_CP_PORT=str(CP_PORT), MDS_PORT=str(API_PORT),
           XDG_CONFIG_HOME=str(CFG), APPDATA=str(CFG), PYTHONIOENCODING="utf-8",
           PYTHONDONTWRITEBYTECODE="1", DOMAIN="storage.test")
PROCS, LOG = [], None
FAILS, COUNT = [], 0


def check(name, ok, got=""):
    global COUNT
    COUNT += 1
    if ok:
        print("PASS " + name, flush=True)
    else:
        FAILS.append(name)
        print("FAIL %s   got: %s" % (name, str(got)[:300]), flush=True)


def request(port, method, url, body=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=120)
    try:
        c.request(method, up.quote(url, safe="/?=&%:._-"), body=body, headers=headers or {})
        r = c.getresponse()
        return r.status, r.read(), r.msg
    except (ConnectionError, http.client.HTTPException) as ex:
        return 0, str(ex).encode(), {}
    finally:
        c.close()


# every request gets its own client address: copyparty bans an address after a few bad passwords
# or dead cookies, and a banned client would make all "cannot read this" checks pass for nothing
IPS = itertools.count(1)


def fwd():
    n = next(IPS)
    return {"X-Forwarded-Proto": "https", "X-Forwarded-For": "10.1.%d.%d" % (n // 250, n % 250 + 1)}


def cp(method, url, cookie=None, body=None, headers=None):
    """copyparty request the way it arrives through Caddy; retries while it reloads"""
    h = dict(fwd(), **(headers or {}))
    if cookie:
        h["Cookie"] = "cppws=" + cookie
    for _ in range(40):
        s, b, m = request(CP_PORT, method, url, body, h)
        assert b"thank you for playing" not in b, "test client got banned"
        if s != 503:
            break
        time.sleep(0.5)
    return s, b, m


def api(method, url, cookie=None, body=None, headers=None, csrf=True):
    h = {}
    if cookie:
        h["Cookie"] = "cppws=" + cookie
    if csrf and method != "GET":
        h["X-MDS"] = "1"
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    s, b, m = request(API_PORT, method, url, data, h)
    try:
        return s, json.loads(b), m
    except ValueError:
        return s, b, m


def multipart(fields):
    bnd = "----mdstest"
    out = "".join('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (bnd, k, v) for k, v in fields)
    return (out + "--%s--\r\n" % bnd).encode(), {"Content-Type": "multipart/form-data; boundary=" + bnd}


def login(user, pw):
    body, h = multipart((("act", "login"), ("uname", user), ("cppwd", pw)))
    s, b, m = cp("POST", "/", body=body, headers=h)
    for c in m.get_all("Set-Cookie") or []:
        k, v = c.split(";")[0].split("=", 1)
        if k == "cppws" and v != "x":
            return v
    return None


def up2k(cookie, folder, name, data):
    hs = json.dumps({"name": name, "size": len(data), "lmod": 1700000000, "life": 0,
                     "hash": [base64.urlsafe_b64encode(hashlib.sha512(data).digest()[:33]).decode()]}).encode()
    s, b, _ = cp("POST", folder, cookie, hs, {"Content-Type": "text/plain"})
    if s != 200:
        return s
    j = json.loads(b)
    for h in j["hash"]:
        s, b, _ = cp("POST", up.unquote(j["purl"]), cookie, data,
                     {"X-Up2k-Hash": h, "X-Up2k-Wark": j["wark"], "Content-Type": "application/octet-stream"})
    return s


def listing(cookie, url):
    s, b, _ = cp("GET", url + "?ls", cookie)
    if s != 200:
        return s, None
    j = json.loads(b)
    return s, sorted(up.unquote(x["href"].split("?")[0]).rstrip("/") for x in j["dirs"] + j["files"])


def share(cookie, key, path, pw=""):
    folder = path if path.endswith("/") else path.rsplit("/", 1)[0] + "/"
    body = json.dumps({"k": key, "vp": [path], "pw": pw, "exp": "60", "perms": ["read"]}).encode()
    return cp("POST", folder + "?share", cookie, body, {"Content-Type": "text/plain"})[0]


def shared(key, name, pw=None):
    return cp("GET", "/s/%s/%s" % (key, name), headers={"PW": pw} if pw else None)[:2]


def spawn(args, **kw):
    p = subprocess.Popen(args, env=ENV, stdout=LOG, stderr=subprocess.STDOUT, **kw)
    PROCS.append(p)
    return p


def write_conf():
    text = (REPO / "image" / "copyparty.conf").read_text(encoding="utf-8")
    for old, new in (("chdir: /w", "chdir: " + W.as_posix()), ("p: 3923", "p: %d" % CP_PORT),
                     ("/cfg/", CFG.as_posix() + "/")):
        assert old in text, old
        text = text.replace(old, new)
    if os.name == "nt":
        # copyparty keeps index databases open, and Windows cannot rename or remove a directory
        # holding an open file (Linux can; CI runs this test with the unchanged setting)
        text = text.replace("  nos-hdd", "  nos-hdd\n  hist: " + (CFG / "hist").as_posix())
    (RUN / "copyparty.conf").write_text(text, encoding="utf-8")


def init():
    r = subprocess.run([sys.executable, str(SERVICE / "mds.py"), "init"], env=ENV, stdout=LOG, stderr=subprocess.STDOUT)
    assert r.returncode == 0, "init failed"


def wait_port(port):
    for _ in range(150):
        try:
            socket.create_connection(("127.0.0.1", port), 1).close()
            return
        except OSError:
            time.sleep(0.2)
    raise Exception("port %d did not open" % port)


def start():
    init()
    write_conf()
    spawn([sys.executable, "-m", "copyparty", "-c", str(RUN / "copyparty.conf")], cwd=W)
    wait_port(CP_PORT)
    spawn([sys.executable, str(SERVICE / "mds.py"), "serve"])
    wait_port(API_PORT)


def stop():
    for p in PROCS:
        p.terminate()
    for p in PROCS:
        p.wait(20)
    PROCS.clear()


def state():
    return json.loads((CFG / "mds" / "state.json").read_text(encoding="utf-8"))


def all_text():
    LOG.flush()
    return (RUN / "out.log").read_text(encoding="utf-8", errors="replace")


ADMIN_PW, BAK_PW = "Old-admin-pass-1", "Old-bak-pass-22"
ALI_PW, SARA_PW = "ali-password-1", "sara-password-1"
PHOTOS = "عکس‌ها"
DOCS = "Sara docs"


def start_sh_filter(text):
    """run the log filter loop of start.sh, as written there"""
    loop = re.search(r"^while IFS= read.*?^done", (REPO / "image" / "start.sh").read_text(encoding="utf-8"),
                     re.M | re.S)[0].replace(" < /tmp/cp.log &", "")
    loop = loop.split("\ndone")[0] + "\ndone"
    sh = shutil.which("sh") or r"C:\Program Files\Git\bin\sh.exe"
    return subprocess.run([sh, "-c", loop], input=text.encode("utf-8"), capture_output=True, check=True).stdout.decode(
        "utf-8", "replace")


def main():
    # ----- a phase 1 installation with data -----
    for d in (CFG, W / "backup", W / "old stuff"):
        d.mkdir(parents=True, exist_ok=True)
    (W / "top.txt").write_text("top-content")
    (W / "old stuff" / "o.txt").write_text("old-content")
    (W / "backup" / "b.txt").write_text("bak-content")
    (CFG / "users.conf").write_text(
        "[accounts]\n  admin: %s\n  bak: %s\n\n[/]\n  /w\n  accs:\n    rwmd: admin\n\n"
        "[/backup]\n  /w/backup\n  accs:\n    rwmd: admin\n    w: bak\n" % (ADMIN_PW, BAK_PW), encoding="utf-8")
    before = {p.relative_to(W).as_posix(): p.read_bytes() for p in W.rglob("*") if p.is_file()}
    original_conf = (CFG / "users.conf").read_text(encoding="utf-8")

    start()
    check("migration: old users.conf kept as backup", not (CFG / "users.conf").exists()
          and (CFG / "users.conf.phase1").read_text(encoding="utf-8") == original_conf)
    check("migration: user files untouched", all((W / k).read_bytes() == v for k, v in before.items()))
    check("migration: no first-passwords.txt", not (CFG / "first-passwords.txt").exists())
    admin = login("admin", ADMIN_PW)
    bak = login("bak", BAK_PW)
    check("migration: old admin and bak passwords work", bool(admin and bak))
    check("wrong password rejected", login("admin", "nope-nope-nope") is None)
    conf = (CFG / "mds" / "users.conf").read_text(encoding="utf-8")
    check("no plaintext password in state or config",
          not any(x in conf + json.dumps(state()) for x in (ADMIN_PW, BAK_PW)))

    from copyparty.pwhash import PWHash
    from store import hash_pw
    theirs = PWHash(type("A", (), {"ah_alg": "scrypt", "ah_salt": "some-salt"})()).hash("ali:" + ALI_PW)
    check("our hash equals copyparty's scrypt hash", hash_pw("some-salt", "ali", ALI_PW) == theirs, theirs)

    # ----- /api basics -----
    s, j, _ = api("GET", "/api/me", admin)
    names = sorted(f["name"] for f in j.get("folders", []))
    check("admin /api/me lists every top folder", s == 200 and j["admin"] and names == ["backup", "old stuff"], j)
    check("anonymous gets 401", api("GET", "/api/me")[0] == 401)
    check("garbage cookie gets 401", api("GET", "/api/me", "nonsense")[0] == 401)
    check("mutation without X-MDS is 403",
          api("POST", "/api/folders", admin, {"name": "nope", "quota": None}, csrf=False)[0] == 403)
    check("foreign Origin is 403", api("POST", "/api/folders", admin, {"name": "nope", "quota": None},
                                       headers={"Origin": "https://evil.example"})[0] == 403)
    check("nothing was created by the refused requests", not (W / "nope").exists())

    s, j, _ = api("POST", "/api/folders", admin, {"name": PHOTOS, "quota": 6 << 20})
    check("create folder (Persian, ZWNJ)", s == 201 and (W / PHOTOS).is_dir(), j)
    s, j, _ = api("POST", "/api/folders", admin, {"name": DOCS, "quota": None})
    check("create folder with a space", s == 201, j)
    s, j, _ = api("POST", "/api/folders", admin, {"name": "old stuff", "quota": None})
    check("existing directory is adopted", s == 201 and (W / "old stuff" / "o.txt").read_text() == "old-content", j)
    check("duplicate folder is 409", api("POST", "/api/folders", admin, {"name": "sara DOCS", "quota": None})[0] == 409)

    bad = ["a/b", "..", ".hidden", "a.b", "x\ny", "a#b", "a  #b", "${HOME}", "a%b", "[/f]", "a:b", " pad", "pad ",
           "", "x" * 65, "a\\b", "a{b}", "q?", "\u200c", "a\tb", unicodedata.normalize("NFD", "é") + "\x00"]
    for n in bad:
        s, j, _ = api("POST", "/api/folders", admin, {"name": n, "quota": None})
        if s != 400 or j.get("error") != "bad_name":
            check("bad folder name rejected: %r" % n, False, (s, j))
    check("bad folder names rejected (%d)" % len(bad), True)
    for n in ("backup", "BackUp", "_mds"):
        s, j, _ = api("POST", "/api/folders", admin, {"name": n, "quota": None})
        check("reserved folder name %s" % n, s == 403 and j["error"] == "reserved", (s, j))

    for n in ("A", "Ali", "x", "a b", "a:b", "a\nb", "s_abc", "_mds", "admin", "bak", "leeloo_dallas", "u" * 33, "a,b"):
        s, j, _ = api("POST", "/api/users", admin, {"name": n, "password": "long-enough-1", "folders": []})
        if s not in (400, 403):
            check("bad user name rejected: %r" % n, False, (s, j))
    check("bad user names rejected", sorted(state()["users"]) == ["admin", "bak"], sorted(state()["users"]))
    for pw in ("short", "with\nnewline", " leading-space", "x" * 65):
        s, j, _ = api("POST", "/api/users", admin, {"name": "weak", "password": pw, "folders": []})
        check("weak password rejected (%d chars)" % len(pw), s == 400 and j["error"] == "weak_password", (s, j))
    s, j, _ = api("POST", "/api/users", admin, {"name": "ali", "password": ALI_PW, "folders": ["backup"]})
    check("backup cannot be granted", s == 403 and j["error"] == "reserved", (s, j))

    s, j, _ = api("POST", "/api/users", admin, {"name": "ali", "password": ALI_PW, "folders": [PHOTOS]})
    check("create user ali", s == 201, j)
    s, j, _ = api("POST", "/api/users", admin, {"name": "sara", "password": SARA_PW, "folders": [DOCS]})
    check("create user sara", s == 201, j)
    check("duplicate user is 409",
          api("POST", "/api/users", admin, {"name": "ali", "password": ALI_PW, "folders": []})[0] == 409)
    check("admin session survives other changes", api("GET", "/api/me", admin)[0] == 200)
    ali, sara = login("ali", ALI_PW), login("sara", SARA_PW)
    check("new users can log in", bool(ali and sara))

    # ----- isolation -----
    check("sara uploads (up2k)", up2k(sara, "/f/%s/" % DOCS, "s.txt", b"sara-content") == 200)
    check("ali uploads (up2k)", up2k(ali, "/f/%s/" % PHOTOS, "a.txt", b"alpha-content") == 200)
    png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
    check("sara uploads an image", up2k(sara, "/f/%s/" % DOCS, "p.png", png) == 200)

    time.sleep(3.5)  # the size cache
    s, j, _ = api("GET", "/api/me", ali)
    check("ali /api/me shows only own folder", [f["name"] for f in j["folders"]] == [PHOTOS] and not j["admin"], j)
    check("folder used bytes", j["folders"][0]["used"] == 13 and j["folders"][0]["quota"] == 6 << 20, j)
    check("ali reads own file", cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] == b"alpha-content")
    check("ali sees only own folder in /f/", listing(ali, "/f/")[1] in ([PHOTOS], None), listing(ali, "/f/"))
    secrets_ = (b"sara-content", b"old-content", b"top-content", b"bak-content", b"s.txt", b"o.txt", b"b.txt")
    urls = ["/f/?ls", "/f/?zip", "/f/?tar", "/?ls", "/f/top.txt", "/f/old stuff/o.txt", "/f/old stuff/?ls",
            "/f/backup/b.txt", "/f/backup/?ls", "/backup/b.txt"]
    for tail in ("s.txt", "?ls", "?zip", "?tar", "p.png?th=w", "p.png", "s.txt?dl"):
        urls.append("/f/%s/%s" % (DOCS, tail))
    urls += ["/f/%s/../%s/s.txt" % (PHOTOS, DOCS), "/f/%s/%%2e%%2e/%s/s.txt" % (PHOTOS, DOCS),
             "/f/%s//s.txt" % DOCS]
    for u in urls:
        s, b, _ = cp("GET", u, ali)
        # error pages repeat the requested name, so only successful replies can leak
        leak = s == 200 and (any(x in b for x in secrets_) or (b.startswith(b"PK") and b"sara" in b))
        if u.endswith("?th=w"):
            # without access copyparty answers with a generic svg icon
            leak = s == 200 and not b.startswith(b"<?xml")
        check("ali gets nothing from " + u, not leak, (s, b[:150]))
    s, b, _ = cp("GET", "/f/%s/p.png?th=w" % DOCS, admin)
    check("admin gets a real thumbnail, not the placeholder icon", s == 200 and not b.startswith(b"<?xml"), (s, b[:60]))
    s, b, _ = cp("POST", "/?srch", ali, json.dumps({"q": "name like *"}).encode(), {"Content-Type": "text/plain"})
    check("search shows only own files", s == 200 and b"a.txt" in b and not any(x in b for x in secrets_), (s, b[:300]))

    for src, dst in (("/f/%s/a.txt" % PHOTOS, "/f/%s/stolen.txt" % DOCS), ("/f/%s/a.txt" % PHOTOS, "/f/stolen.txt"),
                     ("/f/%s/s.txt" % DOCS, "/f/%s/s.txt" % PHOTOS)):
        s = cp("POST", src + "?move=" + up.quote(dst), ali)[0]
        check("ali cannot move %s -> %s" % (src, dst), s != 201 and (W / DOCS / "s.txt").exists()
              and (W / PHOTOS / "a.txt").exists() and not (W / "stolen.txt").exists(), s)
    cp("POST", "/f/%s/s.txt?delete" % DOCS, ali)
    check("ali cannot delete sara's file", (W / DOCS / "s.txt").exists())
    cp("POST", "/?delete", ali, json.dumps(["/f/%s/s.txt" % DOCS]).encode())
    check("ali cannot delete sara's file by list", (W / DOCS / "s.txt").exists())

    for u, want in (("/f/", ["backup", "old stuff", "top.txt", PHOTOS, DOCS]), ("/f/%s/" % DOCS, ["p.png", "s.txt"]),
                    ("/f/old stuff/", ["o.txt"]), ("/f/backup/", ["b.txt"])):
        s, got = listing(admin, u)
        check("admin lists " + u, s == 200 and all(x in got for x in want), got)
    check("admin reads sara's file", cp("GET", "/f/%s/s.txt" % DOCS, admin)[1] == b"sara-content")

    # ----- admin API for non-admins -----
    for who, c in (("user", ali), ("bak", bak)):
        for method, url, body in (("GET", "/api/users", None), ("POST", "/api/users", {"name": "zz"}),
                                  ("PATCH", "/api/users/sara", {"password": "hijack-password"}),
                                  ("DELETE", "/api/users/sara", None), ("GET", "/api/folders", None),
                                  ("POST", "/api/folders", {"name": "zz"}), ("PATCH", "/api/folders/" + up.quote(DOCS), {"quota": 1}),
                                  ("DELETE", "/api/folders/" + up.quote(DOCS), None), ("GET", "/api/status", None)):
            s = api(method, url, c, body)[0]
            check("%s 403 on %s %s" % (who, method, url), s == 403, s)
    s, j, _ = api("GET", "/api/status", admin)
    check("status", s == 200 and j["disk"]["total"] > j["disk"]["free"] > 0 and j["domain"] == "storage.test", j)
    s, j, _ = api("GET", "/api/users", admin)
    check("user list", [u["name"] for u in j["users"]] == ["admin", "ali", "bak", "sara"]
          and "hash" not in json.dumps(j), j)
    for n in ("admin", "bak"):
        check(n + " cannot be deleted", api("DELETE", "/api/users/" + n, admin)[0] == 403)
        check(n + " cannot be disabled", api("PATCH", "/api/users/" + n, admin, {"disabled": True})[0] == 403)

    # ----- bak -----
    s = cp("PUT", "/f/backup/new.bin", bak, b"from-router")[0]
    check("bak uploads", s == 201 and (W / "backup" / "new.bin").read_bytes() == b"from-router", s)
    cp("PUT", "/f/backup/new.bin", bak, b"changed")
    check("bak cannot overwrite", (W / "backup" / "new.bin").read_bytes() == b"from-router")
    cp("DELETE", "/f/backup/new.bin", bak)
    check("bak cannot delete", (W / "backup" / "new.bin").exists())
    check("bak cannot read", b"from-router" not in cp("GET", "/f/backup/new.bin", bak)[1])

    # ----- quota -----
    s = cp("PUT", "/f/%s/big.bin" % PHOTOS, ali, os.urandom(7 << 20))[0]
    check("quota is enforced", s not in (200, 201), s)

    # ----- shares and revocation -----
    check("ali creates a share", share(ali, "aliopen00001", "/f/%s/a.txt" % PHOTOS) == 201)
    check("ali creates a password share", share(ali, "alilock00001", "/f/%s/a.txt" % PHOTOS, "Sh4re.pw-_") == 201)
    check("sara creates a share", share(sara, "saraopen0001", "/f/%s/s.txt" % DOCS) == 201)
    check("ali cannot share sara's file", share(ali, "steal0000001", "/f/%s/s.txt" % DOCS) != 201)
    check("open share works anonymously", shared("aliopen00001", "a.txt") == (200, b"alpha-content"))
    check("password share without password fails", shared("alilock00001", "a.txt")[0] in (401, 403))
    check("password share: raw share password in PW header",
          shared("alilock00001", "a.txt", "Sh4re.pw-_") == (200, b"alpha-content"))
    s, j, _ = api("GET", "/api/shares", ali)
    mine = {x["key"]: x for x in j["shares"]}
    check("own shares listed", sorted(mine) == ["alilock00001", "aliopen00001"] and mine["alilock00001"]["password"]
          and not mine["aliopen00001"]["password"] and mine["aliopen00001"]["path"] == "/f/%s/a.txt" % PHOTOS
          and mine["aliopen00001"]["expires"] > time.time(), j)
    check("admin sees all shares", len(api("GET", "/api/shares", admin)[1]["shares"]) == 3)
    check("sara cannot delete ali's share", api("DELETE", "/api/shares/aliopen00001", sara)[0] == 404)
    check("...and it still works", shared("aliopen00001", "a.txt")[0] == 200)
    check("owner deletes own share", api("DELETE", "/api/shares/aliopen00001", ali)[0] == 200)
    check("deleted share is gone", shared("aliopen00001", "a.txt")[0] != 200)

    # own password change
    check("wrong old password", api("POST", "/api/password", ali, {"old": "no", "new": "new-password-9"})[0] == 403)
    s, j, m = api("POST", "/api/password", ali, {"old": ALI_PW, "new": "ali-password-2"})
    fresh = (m.get("Set-Cookie") or "").split(";")[0].split("=", 1)[-1]
    check("own password change returns a new cookie", s == 200 and fresh and fresh != ali, (s, j))
    check("old cookie is dead (api)", api("GET", "/api/me", ali)[0] == 401)
    check("old cookie is dead (files)", cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("new cookie works", api("GET", "/api/me", fresh)[0] == 200
          and cp("GET", "/f/%s/a.txt" % PHOTOS, fresh)[1] == b"alpha-content")
    check("old password is dead", login("ali", ALI_PW) is None)
    ali = fresh

    # admin reset
    share(ali, "alireset0001", "/f/%s/a.txt" % PHOTOS)
    s, j, _ = api("PATCH", "/api/users/ali", admin, {"password": "ali-password-3"})
    check("admin resets a password", s == 200, j)
    check("reset: old cookie dead", api("GET", "/api/me", ali)[0] == 401
          and cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("reset: share links dead", shared("alireset0001", "a.txt")[0] != 200
          and shared("alilock00001", "a.txt", "Sh4re.pw-_")[0] != 200)
    check("reset: other users untouched", api("GET", "/api/me", sara)[0] == 200
          and shared("saraopen0001", "s.txt")[0] == 200)
    ali = login("ali", "ali-password-3")
    check("reset: new password works", bool(ali))

    # grant removal
    share(ali, "aligrant0001", "/f/%s/a.txt" % PHOTOS)
    check("remove grant", api("PATCH", "/api/users/ali", admin, {"folders": []})[0] == 200)
    check("grant removed: no access", cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("grant removed: share dead", shared("aligrant0001", "a.txt")[0] != 200)
    check("grant removed: still logged in", api("GET", "/api/me", ali)[1].get("folders") == [])
    api("PATCH", "/api/users/ali", admin, {"folders": [PHOTOS]})
    check("grant restored: access", cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] == b"alpha-content")
    check("grant restored: old share stays dead", shared("aligrant0001", "a.txt")[0] != 200)

    # disable
    share(ali, "alidisab0001", "/f/%s/a.txt" % PHOTOS)
    check("disable user", api("PATCH", "/api/users/ali", admin, {"disabled": True})[0] == 200)
    check("disabled: cookie dead", api("GET", "/api/me", ali)[0] == 401
          and cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("disabled: share dead", shared("alidisab0001", "a.txt")[0] != 200)
    check("disabled: cannot log in", login("ali", "ali-password-3") is None)
    api("PATCH", "/api/users/ali", admin, {"disabled": False})
    check("re-enabled: old cookie stays dead", api("GET", "/api/me", ali)[0] == 401
          and cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("re-enabled: old share stays dead", shared("alidisab0001", "a.txt")[0] != 200)
    ali = login("ali", "ali-password-3")

    # delete
    share(ali, "alidelet0001", "/f/%s/a.txt" % PHOTOS)
    check("delete user", api("DELETE", "/api/users/ali", admin)[0] == 200)
    check("deleted: cookie dead", api("GET", "/api/me", ali)[0] == 401
          and cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("deleted: share dead", shared("alidelet0001", "a.txt")[0] != 200)
    check("deleted: files stay", (W / PHOTOS / "a.txt").read_bytes() == b"alpha-content")
    api("POST", "/api/users", admin, {"name": "ali", "password": "ali-password-3", "folders": [PHOTOS]})
    check("same name again: old cookie dead", api("GET", "/api/me", ali)[0] == 401
          and cp("GET", "/f/%s/a.txt" % PHOTOS, ali)[1] != b"alpha-content")
    check("same name again: old share dead", shared("alidelet0001", "a.txt")[0] != 200)
    ali = login("ali", "ali-password-3")

    # ----- a user against their own top folder -----
    cp("POST", "/f/%s?move=%s" % (PHOTOS, up.quote("/f/%s/renamed" % PHOTOS)), ali)
    cp("POST", "/f/%s/?move=%s" % (PHOTOS, up.quote("/f/mine")), ali)
    check("user cannot move own top folder", (W / PHOTOS / "a.txt").exists() and not (W / "mine").exists())
    api("POST", "/api/users", admin, {"name": "temp", "password": "temp-password-1", "folders": []})
    api("POST", "/api/folders", admin, {"name": "scratch", "quota": None})
    api("PATCH", "/api/users/temp", admin, {"folders": ["scratch"]})
    temp = login("temp", "temp-password-1")
    cp("PUT", "/f/scratch/t.txt", temp, b"x")
    s = cp("POST", "/f/scratch/?delete", temp)[0]
    print("NOTE ?delete on own top folder: status %d, directory still there: %s" % (s, (W / "scratch").is_dir()))
    check("?delete on own folder stays inside it", (W / "top.txt").exists() and (W / DOCS / "s.txt").exists())
    api("GET", "/api/me", temp)
    s, b, m = cp("GET", "/f/%s" % PHOTOS, admin)
    print("NOTE folder address without the slash: status %d, type %s, location %s"
          % (s, m.get("Content-Type"), m.get("Location")))
    check("a folder emptied that way comes back", (W / "scratch").is_dir()
          and cp("PUT", "/f/scratch/again.txt", temp, b"y")[0] == 201)

    # ----- folder rename / delete -----
    share(admin, "adminren0001", "/f/%s/s.txt" % DOCS)
    for url, body, code in (("/api/folders/backup", {"name": "b2"}, "reserved"),
                            ("/api/folders/" + up.quote(DOCS), {"name": "backup"}, "reserved"),
                            ("/api/folders/" + up.quote(DOCS), {"name": PHOTOS}, "exists"),
                            ("/api/folders/" + up.quote(DOCS), {"name": "../x"}, "bad_name"),
                            ("/api/folders/nothing", {"name": "x1"}, "not_found")):
        s, j, _ = api("PATCH", url, admin, body)
        check("rename refused: %s" % code, j.get("error") == code, (s, j))
    s, j, _ = api("PATCH", "/api/folders/" + up.quote(DOCS), admin, {"name": "Sara new", "quota": 1 << 30})
    check("rename folder", s == 200 and (W / "Sara new" / "s.txt").exists() and not (W / DOCS).exists(), j)
    check("rename keeps grants", [f["name"] for f in api("GET", "/api/me", sara)[1]["folders"]] == ["Sara new"])
    r = cp("GET", "/f/Sara new/s.txt", sara)
    check("renamed folder readable", r[1] == b"sara-content", r[:2])
    check("rename removes old share links", not [x for x in api("GET", "/api/shares", admin)[1]["shares"]
                                                  if x["key"] in ("adminren0001", "saraopen0001")])
    s, j, _ = api("DELETE", "/api/folders/" + up.quote("Sara new"), admin)
    check("delete non-empty folder is 409", s == 409 and j["error"] == "not_empty", (s, j))
    check("delete backup refused", api("DELETE", "/api/folders/backup", admin)[1].get("error") == "reserved")
    api("POST", "/api/folders", admin, {"name": "empty one", "quota": None})
    api("PATCH", "/api/users/sara", admin, {"folders": ["Sara new", "empty one"]})
    time.sleep(2)
    s, j, _ = api("DELETE", "/api/folders/" + up.quote("empty one"), admin)
    check("delete empty folder", s == 200 and not (W / "empty one").exists(), j)
    check("deleted folder leaves the grants", state()["users"]["sara"]["folders"] == ["Sara new"])
    s, j, _ = api("PATCH", "/api/folders/backup", admin, {"quota": 1 << 30})
    check("backup quota can be set", s == 200, j)
    s, j, _ = api("GET", "/api/folders", admin)
    by = {f["name"]: f for f in j["folders"]}
    check("folder list", by["backup"]["reserved"] and by["Sara new"]["users"] == ["sara"]
          and by["Sara new"]["quota"] == 1 << 30 and by["old stuff"]["users"] == [], j)

    # ----- logout -----
    s, j, m = api("POST", "/api/logout", sara)
    check("logout expires the cookie", s == 200 and "cppws=x" in m.get("Set-Cookie", "")
          and "Max-Age=0" in m.get("Set-Cookie", ""))

    # ----- restart -----
    stop()
    start()
    check("restart: admin password", bool(login("admin", ADMIN_PW)))
    s, j, _ = api("GET", "/api/me", login("sara", SARA_PW))
    check("restart: users and grants kept", s == 200 and [f["name"] for f in j["folders"]] == ["Sara new"], j)
    check("restart: cookie still valid", api("GET", "/api/me", admin)[0] == 200)
    log_text = all_text()
    # copyparty prints posted JSON; start.sh hides the line that carries a share password
    log_text = start_sh_filter(log_text)
    check("start.sh log filter ran and hid the share request", "json=(hidden)" in log_text)
    pws = (ADMIN_PW, BAK_PW, ALI_PW, SARA_PW, "ali-password-2", "ali-password-3", "nope-nope-nope", "Sh4re.pw-_",
           state()["internal"])
    leaked = [p[:3] + "..." for p in pws if p in log_text]
    check("no password in any log", not leaked, leaked)
    stop()

    # ----- fresh install -----
    for d in (CFG, W):
        retry(lambda: shutil.rmtree(d))  # Windows frees the files a moment after the processes end
        d.mkdir()
    start()
    first = (CFG / "first-passwords.txt").read_text()
    a = re.search(r"^admin.*: (\S+)$", first, re.M).group(1)
    b = re.search(r"^bak.*: (\S+)$", first, re.M).group(1)
    check("fresh: random passwords work", len(a) == len(b) == 16 and a != b and bool(login("admin", a) and login("bak", b)))
    check("fresh: /w/backup created", (W / "backup").is_dir())
    check("fresh: passwords not logged", a not in all_text() and b not in all_text())
    stop()
    init()
    check("fresh: first-passwords.txt not rewritten", (CFG / "first-passwords.txt").read_text() == first)


if __name__ == "__main__":
    LOG = open(RUN / "out.log", "wb")
    try:
        main()
    except Exception:
        traceback.print_exc()
        FAILS.append("crashed")
    finally:
        try:
            stop()
        except Exception:
            pass
        LOG.close()
    if FAILS:
        print("---- last log lines ----")
        print("\n".join((RUN / "out.log").read_text(encoding="utf-8", errors="replace").splitlines()[-60:]))
    print("\n%d checks, %d failed%s" % (COUNT, len(FAILS), (": " + "; ".join(FAILS)) if FAILS else ""))
    print("run folder: %s" % RUN)
    if not FAILS:
        shutil.rmtree(RUN, ignore_errors=True)
    sys.exit(1 if FAILS else 0)
