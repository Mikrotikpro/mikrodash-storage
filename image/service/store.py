"""State of MikroDash Storage (/cfg/mds, the source of truth) and what follows from it:
the generated copyparty config, the sessions and shares databases, and reloads."""
import base64
import contextlib
import copy
import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import threading
import time
import unicodedata
import urllib.request

CFG = os.environ.get("MDS_CFG", "/cfg")
W = os.environ.get("MDS_W", "/w")
CP = "http://127.0.0.1:%s" % os.environ.get("MDS_CP_PORT", "3923")
DIR = os.path.join(CFG, "mds")

ADMIN, BAK, INTERNAL, BACKUP = "admin", "bak", "_mds", "backup"
# leeloo_dallas is a built-in superuser name inside copyparty
RESERVED_USERS = {ADMIN, BAK, INTERNAL, "leeloo_dallas"}
RE_USER = re.compile(r"[a-z0-9_-]{2,32}")


class Err(Exception):
    STATUS = {"auth": 401, "forbidden": 403, "bad_password": 403, "reserved": 403,
              "exists": 409, "not_empty": 409, "not_found": 404, "server": 500}

    def __init__(self, code):
        super().__init__(code)
        self.code = code
        self.status = self.STATUS.get(code, 400)


def log(msg):
    print("mds: " + msg, flush=True)


# ---------- validation: everything that ends up in the config file passes here ----------

def valid_user(name):
    return (isinstance(name, str) and bool(RE_USER.fullmatch(name))
            and name not in RESERVED_USERS and not name.startswith("s_"))


def _name_char(c):
    if c in " -_\u200c" or (c.isascii() and c.isalnum()):
        return True
    cat = unicodedata.category(c)
    if "\u00c0" <= c <= "\u024f":
        return cat[0] == "L"
    return "\u0600" <= c <= "\u06ff" and (cat[0] in "LM" or cat == "Nd")


def valid_folder(name):
    return (isinstance(name, str) and 1 <= len(name) <= 64
            and name == unicodedata.normalize("NFC", name) and name == name.strip(" ")
            and all(map(_name_char, name)) and any(c.isalnum() for c in name)
            and name.casefold() not in (BACKUP, INTERNAL))


def check_password(pw):
    # copyparty's login form reads at most 64 bytes
    if (not isinstance(pw, str) or not 8 <= len(pw) or len(pw.encode("utf-8", "replace")) > 64
            or pw != pw.strip() or any(unicodedata.category(c)[0] == "C" and c != "\u200c" for c in pw)):
        raise Err("weak_password")
    return pw


# ---------- files ----------

def write_atomic(path, text, sync=True):
    """sync=False: for files that are rebuilt from state.json at every start"""
    tmp = path + ".new"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        if sync:
            f.flush()
            os.fsync(f.fileno())
    os.replace(tmp, path)


def hash_pw(salt, user, pw):
    """same result as copyparty's `ah-alg: scrypt` with `usernames` (tests compare the two)"""
    ret = ("%s:%s" % (user, pw)).encode("utf-8")
    for _ in range(2):
        ret = hashlib.scrypt(ret, salt=salt.encode("utf-8"), n=16384, r=8, p=4, dklen=24)
    return "+" + base64.urlsafe_b64encode(ret).decode("ascii")


def random_password():
    return "".join(secrets.choice("abcdefghijkmnopqrstuvwxyz23456789") for _ in range(16))


def is_dir(path):
    return os.path.isdir(path) and not os.path.islink(path)


def disk_folders():
    """top-level directories in /w, including ones with names that cannot be granted"""
    with os.scandir(W) as it:
        return sorted(e.name for e in it if e.is_dir(follow_symlinks=False) and not e.name.startswith("."))


def parse_phase1(text):
    accounts, inside = {}, False
    for line in text.splitlines():
        line = line.split("  #")[0].strip()
        if line.startswith("["):
            inside = line == "[accounts]"
        elif inside and ":" in line and not line.startswith("#"):
            name, pw = line.split(":", 1)
            accounts[name.strip()] = pw.strip()
    return accounts


class Store:
    def __init__(self):
        self.lock = threading.RLock()
        self.state = None
        self._used = {}
        self._internal = None

    # ---------- load / first start / migration ----------

    def init(self):
        os.makedirs(os.path.join(DIR, "empty"), exist_ok=True)
        os.makedirs(os.path.join(W, BACKUP), exist_ok=True)
        phase1 = os.path.join(CFG, "users.conf")
        self.state = self.load()
        if self.state is None:
            self.state = self.migrate(phase1) if os.path.exists(phase1) else self.fresh()
            self.save(self.state)
        if os.path.exists(phase1):
            os.replace(phase1, phase1 + ".phase1")
            os.chmod(phase1 + ".phase1", 0o600)
            log("phase 1 users.conf is now users.conf.phase1")
        # covers a crash between saving the state and revoking
        live = {n for n, u in self.state["users"].items() if not u["disabled"]}
        self.drop_sessions(lambda un: un not in live and un != INTERNAL and not un.startswith("s_"))
        self.drop_shares(lambda un, vp: un not in live)
        conf = self.render(self.state)
        write_atomic(os.path.join(DIR, "users.conf"), conf)
        write_atomic(os.path.join(DIR, "users.conf.good"), conf)

    def load(self):
        found = False
        for name in ("state.json", "state.json.bak"):
            path = os.path.join(DIR, name)
            if not os.path.exists(path):
                continue
            found = True
            try:
                with open(path, encoding="utf-8") as f:
                    state = json.load(f)
                state["users"][ADMIN], state["salt"], state["folders"]
                return state
            except (ValueError, KeyError, TypeError):
                log("cannot read " + name)
        if found:
            raise SystemExit("mds: the state files in %s are damaged; not starting" % DIR)
        return None

    def empty_state(self):
        return {"salt": secrets.token_urlsafe(18), "internal": secrets.token_urlsafe(32),
                "users": {}, "folders": {}}

    def add_user(self, state, name, pw, folders=()):
        state["users"][name] = {"hash": hash_pw(state["salt"], name, pw), "disabled": False,
                                "folders": list(folders)}

    def fresh(self):
        state = self.empty_state()
        admin_pw, bak_pw = random_password(), random_password()
        self.add_user(state, ADMIN, admin_pw)
        self.add_user(state, BAK, bak_pw)
        write_atomic(os.path.join(CFG, "first-passwords.txt"), (
            "MikroDash Storage - passwords created on first start\n"
            "address: https://%s\n"
            "admin (full access): %s\n"
            "bak (upload only, to /backup/): %s\n"
            "Write these down, then delete this file.\n") % (os.environ.get("DOMAIN", ""), admin_pw, bak_pw))
        log("first start, passwords are in first-passwords.txt in the config folder")
        return state

    def migrate(self, path):
        with open(path, encoding="utf-8-sig") as f:
            accounts = parse_phase1(f.read())
        if not accounts.get(ADMIN):
            raise SystemExit("mds: users.conf has no admin account; not starting")
        state = self.empty_state()
        for name, pw in accounts.items():
            if pw and (name in (ADMIN, BAK) or valid_user(name)):
                self.add_user(state, name, pw)
                if name not in (ADMIN, BAK):
                    log("imported user %s without folder access; grant folders in the web app" % name)
            else:
                log("NOT imported (reserved or invalid name): %r" % name)
        if BAK not in state["users"]:
            self.add_user(state, BAK, random_password())
        log("phase 1 accounts imported")
        return state

    def save(self, state):
        path = os.path.join(DIR, "state.json")
        if os.path.exists(path):
            shutil.copyfile(path, path + ".bak")
        write_atomic(path, json.dumps(state, ensure_ascii=False, indent=1))

    # ---------- generated config ----------

    def render(self, state):
        w = W.replace("\\", "/")
        users = state["users"]
        live = {n: u for n, u in users.items() if not u["disabled"]}
        out = ["# generated from state.json; changes here are lost", "[global]",
               "  ah-salt: " + state["salt"], "[accounts]"]
        out += ["  %s: %s" % (n, u["hash"]) for n, u in sorted(live.items())]
        key = (state["salt"], state["internal"])
        if not self._internal or self._internal[0] != key:  # scrypt is slow on a router
            self._internal = (key, hash_pw(state["salt"], INTERNAL, state["internal"]))
        out += ["  %s: %s" % (INTERNAL, self._internal[1]),
                "[/f]", "  " + w, "  accs:", "    rwmd: " + ADMIN,
                "[/_mds]", "  %s/empty" % DIR.replace("\\", "/"), "  accs:", "    a: " + INTERNAL]
        folders = dict(state["folders"])
        folders.setdefault(BACKUP, {"quota": None})
        for name, info in sorted(folders.items()):
            if name != BACKUP and not valid_folder(name):
                continue
            path = os.path.join(W, name)
            if os.path.islink(path):
                continue
            os.makedirs(path, exist_ok=True)
            out += ["[/f/%s]" % name, "  %s/%s" % (w, name), "  accs:"]
            if name == BACKUP:
                out += ["    rwmd: " + ADMIN] + (["    w: " + BAK] if BAK in live else [])
            else:
                granted = sorted(n for n, u in live.items() if name in u["folders"] and n not in (ADMIN, BAK))
                out += ["    rwmd: " + ", ".join([ADMIN] + granted)]
            if info["quota"]:
                out += ["  flags:", "    vmaxb: %d" % info["quota"]]
        return "\n".join(out) + "\n"

    def reload(self):
        req = urllib.request.Request(CP + "/?reload=cfg",
                                     headers={"PW": "%s:%s" % (INTERNAL, self.state["internal"])})
        # no proxy: this must reach the loopback listener
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        end = time.time() + 60
        while True:
            try:
                with opener.open(req, timeout=600) as r:
                    if b"have been reloaded" not in r.read():
                        raise OSError("unexpected reload reply")
                return
            except urllib.error.HTTPError as ex:
                if ex.code != 503 or time.time() > end:
                    raise
            except urllib.error.URLError:
                # copyparty still starting, or a hiccup; reloading twice is harmless
                if time.time() > end:
                    raise
            time.sleep(0.5)

    def apply(self, new, revoke=(), shares=None):
        """make `new` the state; `revoke`: users whose sessions end, `shares(owner, path)`: links to delete"""
        with self.lock:
            old = self.state
            conf_path = os.path.join(DIR, "users.conf")
            conf = self.render(new)
            self.save(new)
            write_atomic(conf_path, conf, sync=False)
            self.state = new
            # before the reload, which creates replacement sessions for the revoked users
            self.drop_sessions(lambda un: un in revoke)
            if shares:
                self.drop_shares(shares)
            try:
                self.reload()
            except Exception as ex:
                log("reload failed, going back to the previous config: %s" % ex)
                self.state = old
                self.save(old)
                with open(os.path.join(DIR, "users.conf.good"), encoding="utf-8") as f:
                    write_atomic(conf_path, f.read(), sync=False)
                try:
                    self.reload()
                except Exception as ex2:
                    log("reload of the previous config failed too: %s" % ex2)
                raise Err("server")
            write_atomic(os.path.join(DIR, "users.conf.good"), conf, sync=False)

    # ---------- sessions and shares (copyparty's own databases) ----------

    @contextlib.contextmanager
    def db(self, name):
        path = os.path.join(DIR, name)
        if not os.path.exists(path):
            yield None
            return
        con = sqlite3.connect(path, timeout=10)
        try:
            with con:
                yield con
        finally:
            con.close()

    def session_user(self, sid):
        with self.db("sessions.db") as con:
            row = con and con.execute("select un from us where si = ?", (sid,)).fetchone()
        name = row[0] if row else None
        user = self.state["users"].get(name)
        return name if user and not user["disabled"] else None

    def session_of(self, name):
        with self.db("sessions.db") as con:
            row = con and con.execute("select si from us where un = ?", (name,)).fetchone()
        return row[0] if row else None

    def drop_sessions(self, match):
        with self.db("sessions.db") as con:
            if con:
                gone = [(un,) for (un,) in con.execute("select un from us") if match(un)]
                con.executemany("delete from us where un = ?", gone)

    def shares(self):
        now = time.time()
        ret = []
        with self.db("shares.db") as con:
            if not con:
                return ret
            rows = con.execute("select k, pw, vp, st, un, t0, t1 from sh").fetchall()
            for key, pw, vp, nfiles, owner, t0, t1 in rows:
                if t1 and t1 < now:
                    continue
                path = "/%s/" % vp
                if nfiles == 1:
                    row = con.execute("select vp from sf where k = ?", (key,)).fetchone()
                    path += row[0] if row else ""
                ret.append({"key": key, "path": path, "owner": owner, "password": bool(pw),
                            "created": t0, "expires": t1 or None})
        return ret

    def drop_shares(self, match):
        with self.db("shares.db") as con:
            if con:
                gone = [(k,) for k, un, vp in con.execute("select k, un, vp from sh") if match(un, vp)]
                con.executemany("delete from sh where k = ?", gone)
                con.executemany("delete from sf where k = ?", gone)

    def delete_share(self, key):
        with self.lock:
            with self.db("shares.db") as con:
                if con:
                    con.execute("delete from sh where k = ?", (key,))
                    con.execute("delete from sf where k = ?", (key,))
            try:
                self.reload()
            except Exception as ex:
                log("reload failed: %s" % ex)
                raise Err("server")

    # ---------- users ----------

    def grantable(self, state, names):
        if not isinstance(names, list) or not all(isinstance(n, str) for n in names):
            raise Err("bad_request")
        ret = []
        for name in names:
            if name.casefold() == BACKUP:
                raise Err("reserved")
            if not valid_folder(name):
                raise Err("bad_name")
            if name not in state["folders"]:
                if name not in disk_folders():
                    raise Err("not_found")
                state["folders"][name] = {"quota": None}
            if name not in ret:
                ret.append(name)
        return ret

    def create_user(self, name, password, folders):
        if not valid_user(name):
            raise Err("reserved" if name in RESERVED_USERS or str(name).startswith("s_") else "bad_name")
        check_password(password)
        with self.lock:
            if name in self.state["users"]:
                raise Err("exists")
            new = copy.deepcopy(self.state)
            self.add_user(new, name, password, self.grantable(new, folders))
            # nothing of an earlier user with this name may come back
            self.apply(new, revoke={name}, shares=lambda un, vp: un == name)

    def update_user(self, name, changes):
        if not changes or set(changes) - {"disabled", "password", "folders"}:
            raise Err("bad_request")
        with self.lock:
            if name not in self.state["users"]:
                raise Err("not_found")
            if name in (ADMIN, BAK):
                raise Err("reserved")
            new = copy.deepcopy(self.state)
            user = new["users"][name]
            revoke, lost = set(), []
            if "folders" in changes:
                folders = self.grantable(new, changes["folders"])
                lost = ["f/" + f for f in user["folders"] if f not in folders]
                user["folders"] = folders
            if "disabled" in changes:
                if not isinstance(changes["disabled"], bool):
                    raise Err("bad_request")
                user["disabled"] = changes["disabled"]
                if user["disabled"]:
                    revoke.add(name)
            if "password" in changes:
                user["hash"] = hash_pw(new["salt"], name, check_password(changes["password"]))
                revoke.add(name)

            def dead(un, vp):
                return un == name and (name in revoke or any(vp == p or vp.startswith(p + "/") for p in lost))

            self.apply(new, revoke=revoke, shares=dead)

    def delete_user(self, name):
        with self.lock:
            if name not in self.state["users"]:
                raise Err("not_found")
            if name in (ADMIN, BAK):
                raise Err("reserved")
            new = copy.deepcopy(self.state)
            del new["users"][name]
            self.apply(new, revoke={name}, shares=lambda un, vp: un == name)

    def change_own_password(self, name, password):
        check_password(password)
        with self.lock:
            new = copy.deepcopy(self.state)
            new["users"][name]["hash"] = hash_pw(new["salt"], name, password)
            self.apply(new, revoke={name})
            return self.session_of(name)

    # ---------- folders ----------

    def used(self, name):
        until, size = self._used.get(name, (0, 0))
        if time.monotonic() < until:
            return size
        start, size = time.monotonic(), 0
        stack = [os.path.join(W, name)]
        while stack:
            try:
                with os.scandir(stack.pop()) as it:
                    for e in it:
                        if e.is_dir(follow_symlinks=False):
                            if e.name != ".hist":
                                stack.append(e.path)
                        else:
                            size += e.stat(follow_symlinks=False).st_size
            except OSError:
                pass
        # big folders on a slow disk are walked less often
        end = time.monotonic()
        self._used[name] = (end + max(3, 20 * (end - start)), size)
        return size

    def folder(self, name):
        path = os.path.join(W, name)
        # a user can remove their own top folder by deleting everything in it. Not while a change
        # is running: that could bring back a folder which is being renamed or deleted
        if not os.path.lexists(path) and self.lock.acquire(blocking=False):
            try:
                if name == BACKUP or name in self.state["folders"]:
                    os.makedirs(path, exist_ok=True)
            finally:
                self.lock.release()
        info = self.state["folders"].get(name) or {}
        return {"name": name, "quota": info.get("quota"), "used": self.used(name)}

    def folder_names(self):
        return sorted(set(disk_folders()) | set(self.state["folders"]) | {BACKUP})

    def folders(self):
        users = self.state["users"]
        ret = []
        for name in self.folder_names():
            if name == BACKUP:
                who = [BAK]
            else:
                who = sorted(n for n, u in users.items() if name in u["folders"])
            ret.append(dict(self.folder(name), users=who, reserved=name == BACKUP))
        return ret

    @staticmethod
    def check_quota(quota):
        if quota is None:
            return None
        if type(quota) is not int or not 0 < quota < 2 ** 60:
            raise Err("bad_request")
        return quota

    def name_taken(self, name, but=None):
        fold = name.casefold()
        with os.scandir(W) as it:
            entries = [e.name for e in it]
        return any(n.casefold() == fold and n != but for n in entries + list(self.state["folders"]))

    def create_folder(self, name, quota):
        if isinstance(name, str):
            name = unicodedata.normalize("NFC", name)
            if name.casefold() in (BACKUP, INTERNAL):
                raise Err("reserved")
        if not valid_folder(name):
            raise Err("bad_name")
        quota = self.check_quota(quota)
        with self.lock:
            adopt = is_dir(os.path.join(W, name))
            if name in self.state["folders"] or self.name_taken(name, but=name if adopt else None):
                raise Err("exists")
            if not adopt and os.path.lexists(os.path.join(W, name)):
                raise Err("exists")
            new = copy.deepcopy(self.state)
            new["folders"][name] = {"quota": quota}
            self.apply(new)

    def update_folder(self, name, changes):
        if not changes or set(changes) - {"name", "quota"}:
            raise Err("bad_request")
        with self.lock:
            if name not in self.folder_names():
                raise Err("not_found")
            target = changes.get("name", name)
            if isinstance(target, str):
                target = unicodedata.normalize("NFC", target)
            if name == BACKUP:
                if target != name:
                    raise Err("reserved")
            elif target != name:
                if isinstance(target, str) and target.casefold() in (BACKUP, INTERNAL):
                    raise Err("reserved")
                if not valid_folder(target):
                    raise Err("bad_name")
                if self.name_taken(target, but=name):
                    raise Err("exists")
            elif not valid_folder(name):
                raise Err("bad_name")
            info = dict(self.state["folders"].get(name) or {"quota": None})
            if "quota" in changes:
                info["quota"] = self.check_quota(changes["quota"])
            if target == name:
                new = copy.deepcopy(self.state)
                new["folders"][name] = info
                self.apply(new)
            else:
                self.rename_folder(name, target, info)

    def rename_folder(self, name, target, info):
        original = copy.deepcopy(self.state)
        # take the volume out first so copyparty lets go of the directory
        without = copy.deepcopy(original)
        without["folders"].pop(name, None)
        self.apply(without)
        src, dst = os.path.join(W, name), os.path.join(W, target)
        try:
            retry(lambda: os.rename(src, dst))
        except OSError as ex:
            log("rename failed: %s" % ex)
            self.apply(original)
            raise Err("server")
        new = copy.deepcopy(original)
        new["folders"].pop(name, None)
        new["folders"][target] = info
        for u in new["users"].values():
            u["folders"] = [target if f == name else f for f in u["folders"]]
        old = "f/" + name
        self.apply(new, shares=lambda un, vp: vp == old or vp.startswith(old + "/"))

    def delete_folder(self, name):
        if name == BACKUP:
            raise Err("reserved")
        with self.lock:
            path = os.path.join(W, name)
            if name not in self.folder_names():
                raise Err("not_found")
            # only copyparty's own index may be left
            if is_dir(path) and any(n != ".hist" for n in os.listdir(path)):
                raise Err("not_empty")
            original = copy.deepcopy(self.state)
            new = copy.deepcopy(original)
            new["folders"].pop(name, None)
            for u in new["users"].values():
                u["folders"] = [f for f in u["folders"] if f != name]
            old = "f/" + name
            self.apply(new, shares=lambda un, vp: vp == old or vp.startswith(old + "/"))
            if not is_dir(path):
                return
            try:
                hist = os.path.join(path, ".hist")
                if os.path.isdir(hist):
                    retry(lambda: shutil.rmtree(hist))
                retry(lambda: os.rmdir(path))
            except OSError as ex:
                log("delete failed: %s" % ex)
                self.apply(original)
                raise Err("not_empty" if os.listdir(path) else "server")


def retry(fn, seconds=10):
    end = time.time() + seconds
    while True:
        try:
            return fn()
        except OSError:
            if time.time() > end:
                raise
            time.sleep(0.3)
