"""Interrupted-upload and load check against a running instance.

Set MDS_LOGIN=user:password (or let the server map this IP to an account with ipu).
Usage: python remote_test.py https://host /load/ SIZE_MB
"""
import base64, hashlib, http.client, json, os, sys, time
from urllib.parse import urlsplit

base, folder, mb = urlsplit(sys.argv[1]), sys.argv[2], int(sys.argv[3])
conn = None


def req(method, url, body=None, headers=None):
    global conn
    for attempt in (1, 2):
        try:
            conn = conn or http.client.HTTPSConnection(base.netloc, timeout=120)
            login = os.environ.get("MDS_LOGIN")
            conn.request(method, url, body=body, headers={**(headers or {}), **({"PW": login} if login else {})})
            r = conn.getresponse()
            return r.status, r.read()
        except (ConnectionError, http.client.HTTPException, TimeoutError, OSError):
            conn = None
            if attempt == 2:
                raise


def chunksize(size):
    cs, step = 1 << 20, 1 << 19
    while True:
        for mul in (1, 2):
            n = -(-size // cs)
            if n <= 256 or (cs >= 32 << 20 and n <= 4096):
                return cs
            cs += step
            step *= mul


data = os.urandom(mb << 20)
cs = chunksize(len(data))
parts = [(base64.urlsafe_b64encode(hashlib.sha512(data[o:o + cs]).digest()[:33]).decode(), data[o:o + cs])
         for o in range(0, len(data), cs)]
name, lmod = f"resume-{int(time.time())}.bin", int(time.time())
hs_body = json.dumps({"hash": [h for h, _ in parts], "name": name, "lmod": lmod, "size": len(data)}).encode()


def handshake():
    st, txt = req("POST", folder, hs_body, {"Content-Type": "application/json"})
    assert st == 200, (st, txt[:200])
    return json.loads(txt)


def send(info, items):
    for h, part in items:
        st, txt = req("POST", info["purl"], part, {"Content-Type": "application/octet-stream",
                      "X-Up2k-Hash": h, "X-Up2k-Wark": info["wark"]})
        assert st == 200, (st, txt[:200])


t0 = time.time()
first = handshake()
half = len(parts) // 2
send(first, parts[:half])
conn.close()
conn = None  # the "network drop"
second = handshake()
print(f"after reconnect the server asks for {len(second['hash'])} of {len(parts)} chunks (expected {len(parts) - half})")
ok = len(second["hash"]) == len(parts) - half
send(second, [p for p in parts if p[0] in second["hash"]])
ok &= handshake()["hash"] == []
up = time.time() - t0
print(f"upload {mb} MB: {up:.0f}s, {mb / up:.1f} MB/s")
t0 = time.time()
st, got = req("GET", first["purl"] + first["name"])
down = time.time() - t0
print(f"download: {down:.0f}s, {mb / down:.1f} MB/s, identical={got == data}")
ok &= got == data
print("PASS" if ok else "FAIL")
sys.exit(0 if ok else 1)
