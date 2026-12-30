# Phase 0 results (hAP ax3, RouterOS 7.26beta7, copyparty 1.20.29, Caddy 2.11.9)

| Check | Result |
|---|---|
| Both images pull on the router (ghcr.io and Docker Hub) | pass |
| Data, layers, tmp on the USB flash | pass |
| dst-nat on 443 while the built-in reverse-proxy service is on | pass |
| Let's Encrypt certificate for the domain (staging, then production) | pass; renewal not tested |
| Certificate for a bare IP | not tested |
| Real visitor IP reaches copyparty; spoofed X-Forwarded-For ignored; ban hits one IP only and expires | pass |
| Interrupted up2k upload resumes (local; 200 MB through the router) | pass |
| Upload-only user cannot change, delete, move or download a file | pass (up2k, WebDAV PUT and unpost cases run locally only) |
| Containers cannot reach the router; DNS and internet work | pass; LAN hosts: rule in place, not tested |
| 200 MB upload: CPU peak 17%, ping 72-95 ms, 0% loss, 2.4 MB/s up, 6.7 MB/s down | measured (link-limited) |
| Thumbnails: 4 short MJPEG clips + 1 photo, all under 1.3 s | measured (not real-world video) |
| Routing throughput under load; `im` vs `ac` image; start after router reboot | not tested |

Local run: `python phase0/local_test.py` (36 passed). Remote: `python phase0/remote_test.py https://HOST /FOLDER/ 200`.

Findings for phase 1:
- A zero-byte file can be filled by a later upload. The backup script must refuse to send empty files.
- copyparty needs about 3 minutes for its first start on USB flash.
- The stock ffmpeg cannot write mp4; no effect on serving or thumbnails.
- Logs are buffered in the RouterOS log; use `lo:` when debugging.
- A logged-in user sees the router's identity name and free space; hide in phase 1.

The upload-only account was also checked with its real password (HTTP basic auth). The rollback script has not been run.
