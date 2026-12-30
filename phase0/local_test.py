"""Phase 0 checks against a pinned copyparty on 127.0.0.1. Exit code 1 if any check fails.

Throwaway accounts with random passwords, data under .local/run.
"""
import base64, hashlib, http.client, json, os, secrets, shutil, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUN = ROOT / ".local" / "run"
PORT = 3923
PW = {u: secrets.token_urlsafe(18) for u in ("admin", "alice", "bob", "bak", "carol")}
results = []


def check(name, ok, info=""):
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  [{info}]" if info else ""))


def conf(extra_user=False):
    users = ["admin", "alice", "bob", "bak"] + (["carol"] if extra_user else [])
    out = ["[global]", f"  p: {PORT}", "  i: 127.0.0.1", "  e2dsa", "  usernames",
           "  unpost: 0", "  ban-pw: 50,1,1", "[accounts]"]
    out += [f"  {u}: {PW[u]}" for u in users]
    vols = [("/u/alice", "u/alice", ["rwmd: alice"], ["vmaxb: 40m"]),
            ("/u/bob", "u/bob", ["rwmd: bob"], ["vmaxb: 5m"]),
            ("/backup/site1", "backup/site1", ["w: bak"], ["vmaxb: 5m"]),
            ("/admin", "admin", ["rwmda: admin"], [])]
    if extra_user:
        vols.append(("/u/carol", "u/carol", ["rwmd: carol"], []))
    for url, path, accs, flags in vols:
        d = RUN / "data" / path
        d.mkdir(parents=True, exist_ok=True)
        out += [f"[{url}]", f"  {d.as_posix()}", "  accs:"] + [f"    {a}" for a in accs]
        if flags:
            out += ["  flags:"] + [f"    {f}" for f in flags]
    (RUN / "cp.conf").write_text("\n".join(out) + "\n", encoding="utf-8")


def req(method, url, user=None, body=None, headers=None):
    h = dict(headers or {})
    if user:
        h["PW"] = f"{user}:{PW[user]}"
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=60)
    try:
        c.request(method, url, body=body, headers=h)
        r = c.getresponse()
        return r.status, r.read()
    except (ConnectionError, http.client.HTTPException) as ex:
        return 0, str(ex).encode()
    finally:
        c.close()


def chunksize(size):
    cs, step = 1 << 20, 1 << 19
    while True:
        for mul in (1, 2):
            n = -(-size // cs)
            if n <= 256 or (cs >= 32 << 20 and n <= 4096):
                return cs
            cs += step
            step *= mul


def chunks_of(data):
    cs = chunksize(len(data))
    for ofs in range(0, len(data), cs):
        part = data[ofs:ofs + cs]
        yield base64.urlsafe_b64encode(hashlib.sha512(part).digest()[:33]).decode(), part


def handshake(user, folder, name, data, lmod):
    body = json.dumps({"hash": [h for h, _ in chunks_of(data)], "name": name, "lmod": lmod, "size": len(data)})
    st, txt = req("POST", folder, user, body.encode(), {"Content-Type": "application/json"})
    return st, (json.loads(txt) if st == 200 else txt)


def main():
    shutil.rmtree(RUN, ignore_errors=True)
    RUN.mkdir(parents=True)
    conf()
    log = open(RUN / "server.log", "wb")
    srv = subprocess.Popen([sys.executable, "-X", "utf8", "-m", "copyparty", "-c", str(RUN / "cp.conf")],
                           cwd=RUN, stdout=log, stderr=log)
    try:
        for _ in range(60):
            time.sleep(0.5)
            if req("GET", "/?ls", "admin")[0]:
                break
        time.sleep(2)

        print("\n== isolation")
        req("PUT", "/u/alice/secret.txt", "alice", b"alice data")
        check("owner reads own file", req("GET", "/u/alice/secret.txt", "alice") == (200, b"alice data"))
        for who in ("bob", "bak", None):
            st, body = req("GET", "/u/alice/secret.txt", who)
            check(f"{who or 'anonymous'} cannot read alice's file", b"alice data" not in body, st)
            st, body = req("GET", "/u/alice/?ls", who)
            check(f"{who or 'anonymous'} cannot list alice's folder", b"secret.txt" not in body, st)

        print("\n== quota (bob: 5 MB)")
        check("1 MB accepted", req("PUT", "/u/bob/a.bin", "bob", os.urandom(1 << 20))[0] in (200, 201))
        st, _ = req("PUT", "/u/bob/big.bin", "bob", os.urandom(6 << 20))
        used = sum(f.stat().st_size for f in (RUN / "data/u/bob").glob("*.bin"))
        check("6 MB over quota rejected", used <= 5 << 20, f"http {st}, on disk {used}")

        print("\n== backup user (upload only)")
        bdir = RUN / "data/backup/site1"
        orig = os.urandom(2000)
        target = bdir / "db.enc"
        st, _ = req("PUT", "/backup/site1/db.enc", "bak", orig)
        check("can upload", st in (200, 201) and target.read_bytes() == orig, st)

        def intact(label, st):
            ok = target.exists() and target.read_bytes() == orig
            check(f"original unchanged after {label}", ok, f"http {st}")

        evil = b"EVIL" * 300
        intact("PUT same name", req("PUT", "/backup/site1/db.enc", "bak", evil)[0])
        intact("PUT + Replace header", req("PUT", "/backup/site1/db.enc", "bak", evil, {"Replace": "1"})[0])
        intact("PUT ?replace", req("PUT", "/backup/site1/db.enc?replace", "bak", evil)[0])
        intact("PUT ?apnd", req("PUT", "/backup/site1/db.enc?apnd", "bak", evil)[0])
        for label, q, extra in (("multipart", "", {}), ("multipart ?replace", "?replace", {})):
            bnd = "xxBOUNDARYxx"
            body = (f'--{bnd}\r\nContent-Disposition: form-data; name="act"\r\n\r\nbput\r\n'
                    f'--{bnd}\r\nContent-Disposition: form-data; name="f"; filename="db.enc"\r\n\r\n').encode() \
                + evil + f"\r\n--{bnd}--\r\n".encode()
            intact(label, req("POST", "/backup/site1/" + q, "bak", body,
                              {"Content-Type": f"multipart/form-data; boundary={bnd}", **extra})[0])
        st, info = handshake("bak", "/backup/site1/", "db.enc", evil, int(time.time()))
        if st == 200:
            for h, part in chunks_of(evil):
                req("POST", info["purl"], "bak", part, {"Content-Type": "application/octet-stream", "X-Up2k-Hash": h, "X-Up2k-Wark": info["wark"]})
        intact("up2k same name", st)
        dav = {"User-Agent": "Microsoft-WebDAV-MiniRedir/10.0"}
        intact("WebDAV PUT", req("PUT", "/backup/site1/db.enc", "bak", evil, dav)[0])
        intact("DELETE", req("DELETE", "/backup/site1/db.enc", "bak")[0])
        intact("?delete", req("POST", "/backup/site1/db.enc?delete", "bak")[0])
        intact("WebDAV MOVE", req("MOVE", "/backup/site1/db.enc", "bak",
                                  headers={"Destination": "/backup/site1/moved.enc"})[0])
        intact("?move", req("POST", "/backup/site1/db.enc?move=/backup/site1/moved2.enc", "bak")[0])
        req("PUT", "/backup/site1/other", "bak", evil)
        intact("WebDAV COPY onto it", req("COPY", "/backup/site1/other", "bak",
                                          headers={"Destination": "/backup/site1/db.enc", "Overwrite": "T"})[0])
        intact("WebDAV MOVE onto it", req("MOVE", "/backup/site1/other", "bak",
                                          headers={"Destination": "/backup/site1/db.enc", "Overwrite": "T"})[0])
        st, body = req("GET", "/backup/site1/db.enc", "bak")
        check("cannot download", body != orig, st)
        st, body = req("GET", "/backup/site1/?ls", "bak")
        check("cannot list", b"db.enc" not in body, st)
        # zero-length files: a second upload must not be able to fill them
        req("PUT", "/backup/site1/empty.enc", "bak", b"")
        time.sleep(1)
        req("PUT", "/backup/site1/empty.enc", "bak", evil)
        e = bdir / "empty.enc"
        print(f"INFO empty file after second PUT: {e.stat().st_size if e.exists() else 'gone'} bytes")
        print("INFO files in backup folder:", sorted(p.name for p in bdir.iterdir() if p.name != ".hist"))

        print("\n== reload without restart")
        conf(extra_user=True)
        check("new user unknown before reload", req("PUT", "/u/carol/x", "carol", b"1")[0] not in (200, 201))
        st, _ = req("GET", "/?reload=cfg", "admin")
        time.sleep(4)
        check("admin reload request accepted", st == 200, st)
        check("new user works after reload", req("PUT", "/u/carol/x", "carol", b"1")[0] in (200, 201))
        st, _ = req("GET", "/?reload=cfg", "alice")
        check("normal user cannot reload", st != 200, st)

        print("\n== resumable upload (up2k)")
        data = os.urandom(20 << 20)
        lmod = int(time.time())
        st, first = handshake("alice", "/u/alice/", "video.bin", data, lmod)
        check("handshake", st == 200 and len(first["hash"]) == len(list(chunks_of(data))), st)
        purl = first["purl"]  # chunks go to the folder, not the file
        url = purl + first["name"]
        parts = list(chunks_of(data))
        half = len(parts) // 2
        for h, part in parts[:half]:
            st, txt = req("POST", purl, "alice", part, {"Content-Type": "application/octet-stream", "X-Up2k-Hash": h, "X-Up2k-Wark": first["wark"]})
        check("first half of chunks accepted", st == 200, f"{half}/{len(parts)}")
        st, second = handshake("alice", "/u/alice/", "video.bin", data, lmod)  # "network came back"
        check("server asks only for the missing chunks", st == 200 and len(second["hash"]) == len(parts) - half,
              f"missing {len(second['hash']) if st == 200 else '?'}")
        for h, part in parts:
            if h in second["hash"]:
                req("POST", purl, "alice", part, {"Content-Type": "application/octet-stream", "X-Up2k-Hash": h, "X-Up2k-Wark": second["wark"]})
        st, third = handshake("alice", "/u/alice/", "video.bin", data, lmod)
        check("upload complete", st == 200 and third["hash"] == [], st)
        st, got = req("GET", url, "alice")
        check("downloaded bytes identical", hashlib.sha256(got).digest() == hashlib.sha256(data).digest())
        st, got = req("GET", url, "alice", headers={"Range": f"bytes={10 << 20}-"})
        check("resumable download (Range)", st == 206 and got == data[10 << 20:], st)
    finally:
        srv.terminate()
        srv.wait(10)
        log.close()
    print(f"\n{results.count(True)} passed, {results.count(False)} failed")
    return 0 if all(results) else 1


sys.exit(main())
