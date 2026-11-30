#!/usr/bin/env python3
"""Submit a WebExtension to AMO for signing (unlisted / self-distribution) and
download the signed XPI. Stdlib only.

Credentials come from env or a key=value file:
    AMO_JWT_ISSUER   ("user:12345:67")
    AMO_JWT_SECRET
    AMO_JWT_FILE     optional path, default ~/.config/chitan/amo.env

Usage:
    amo_sign.py <xpi-path> [--channel unlisted|listed] [--out signed.xpi]

Exit codes: 0 signed file written, 1 error, 2 validation errors (printed).
"""
import base64
import hashlib
import hmac
import json
import mimetypes
import os
import secrets
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

API = "https://addons.mozilla.org/api/v5"


def b64url(data: bytes) -> bytes:
    return base64.urlsafe_b64encode(data).rstrip(b"=")


def load_env() -> dict:
    file_path = Path(os.environ.get("AMO_JWT_FILE", "~/.config/chitan/amo.env")).expanduser()
    if file_path.exists():
        for raw in file_path.read_text().splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            os.environ.setdefault(key.strip(), val.strip().strip("'\""))
    issuer = os.environ.get("AMO_JWT_ISSUER")
    secret = os.environ.get("AMO_JWT_SECRET")
    if not issuer or not secret:
        sys.exit("missing AMO_JWT_ISSUER / AMO_JWT_SECRET (env or %s)" % file_path)
    return {"issuer": issuer, "secret": secret}


def make_jwt(creds: dict) -> str:
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(",", ":")).encode())
    now = int(time.time())
    payload = b64url(json.dumps(
        {"iss": creds["issuer"], "jti": secrets.token_hex(16), "iat": now, "exp": now + 60},
        separators=(",", ":"),
    ).encode())
    signing_input = header + b"." + payload
    sig = b64url(hmac.new(creds["secret"].encode(), signing_input, hashlib.sha256).digest())
    return (signing_input + b"." + sig).decode()


_CREDS = None  # set in main(); api() mints a fresh JWT per request (exp is 60s)


def api(method: str, path: str, token: str, body=None, files=None):
    if _CREDS is not None:
        token = make_jwt(_CREDS)
    url = API + path if path.startswith("/") else path
    headers = {"Authorization": "JWT " + token}
    data = None
    if files is not None:
        boundary = "----amo" + secrets.token_hex(8)
        chunks = []
        for name, value in (body or {}).items():
            chunks.append(
                ("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (boundary, name, value)).encode()
            )
        for name, (filename, content) in files.items():
            ctype = mimetypes.guess_type(filename)[0] or "application/octet-stream"
            chunks.append(
                ("--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\n"
                 "Content-Type: %s\r\n\r\n" % (boundary, name, filename, ctype)).encode()
            )
            chunks.append(content)
            chunks.append(b"\r\n")
        chunks.append(("--%s--\r\n" % boundary).encode())
        data = b"".join(chunks)
        headers["Content-Type"] = "multipart/form-data; boundary=" + boundary
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as resp:
            raw = resp.read()
            return resp.status, json.loads(raw or b"{}")
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        try:
            return exc.code, json.loads(raw or b"{}")
        except json.JSONDecodeError:
            return exc.code, {"error": raw.decode(errors="replace")}


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    flags = [a for a in sys.argv[1:] if a.startswith("--")]
    if not args:
        print(__doc__)
        return 1
    xpi = Path(args[0]).expanduser().resolve()
    channel = "listed" if "--channel=listed" in flags else "unlisted"
    out = Path("--out=" + str(Path(args[1]).expanduser())) if len(args) > 1 else xpi.with_name(xpi.stem + "-signed.xpi")

    global _CREDS
    creds = load_env()
    _CREDS = creds
    token = make_jwt(creds)

    status, up = api("POST", "/addons/upload/", token,
                     body={"channel": channel},
                     files={"upload": (xpi.name, xpi.read_bytes())})
    print("upload:", status, up.get("uuid", up))
    if status != 201 and status != 202:
        print(json.dumps(up, indent=2)[:2000])
        return 1
    uuid = up["uuid"]

    for _ in range(60):
        status, detail = api("GET", "/addons/upload/%s/" % uuid, token)
        if detail.get("processed"):
            break
        time.sleep(2)
    else:
        return 1
    if not detail.get("valid"):
        print("validation failed:")
        print(json.dumps(detail.get("validation"), indent=2)[:4000])
        print(json.dumps(detail.get("error"), indent=2)[:2000])
        return 2

    guid = (detail.get("metadata") or {}).get("id") or (detail.get("metadata") or {}).get("guid")
    if not guid:
        # AMO's upload detail no longer reliably carries metadata.id; read it from the XPI
        import zipfile
        with zipfile.ZipFile(xpi) as zf:
            manifest = json.loads(zf.read("manifest.json"))
        bss = manifest.get("browser_specific_settings") or manifest.get("applications") or {}
        guid = (bss.get("gecko") or {}).get("id")
    status, created = api("POST", "/addons/addon/", token,
                          body={"version": {"upload": uuid}})
    if status not in (200, 201, 202):
        # add-on already exists -> add a version instead
        status, created = api("POST", "/addons/addon/%s/versions/" % guid, token,
                              body={"upload": uuid})
    print("submit:", status)
    if status not in (200, 201, 202):
        print(json.dumps(created, indent=2)[:3000])
        return 1

    # For unlisted submissions validate/sign happen immediately: the version
    # exists right after create, but file.status stays "unreviewed" forever and
    # the add-on status stays "incomplete" -- both are normal for self-
    # distribution. Poll the *version* detail, not the file status.
    addon_ref = created.get("slug") or guid or detail.get("metadata", {}).get("id")
    version = detail.get("version")
    file_url = None
    ver = {}
    status = None
    # The file URL exists immediately but serves an UNSIGNED zip until the file
    # status leaves "unreviewed" (became "public" ~3 min after submit, 2026-11).
    for _ in range(90):
        status, ver = api("GET", "/addons/addon/%s/versions/%s/" % (addon_ref, version), token)
        if status == 200 and (ver.get("file") or {}).get("url") and ver["file"].get("status") != "unreviewed":
            file_url = ver["file"]["url"]
            print("file status:", ver["file"].get("status"), "channel:", ver.get("channel"))
            break
        time.sleep(5)
    if not file_url:
        print("no signed file yet:", status, json.dumps(ver)[:400])
        return 1

    # Unreviewed file URLs 404 for anonymous clients; the author's JWT unlocks them.
    req = urllib.request.Request(file_url, headers={"Authorization": "JWT " + make_jwt(creds)})
    with urllib.request.urlopen(req, timeout=120) as resp:
        out.write_bytes(resp.read())
    print("signed:", out, out.stat().st_size, "bytes")
    return 0


if __name__ == "__main__":
    sys.exit(main())
