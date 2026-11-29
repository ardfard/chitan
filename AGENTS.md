# Agent notes — chitan

Firefox WebExtension (Manifest V2, TypeScript + esbuild) that adds an LLM writing
assistant to any text field. Add-on ID: `chitan@ngublag.com`.

## Build

```sh
npm install          # first run only
./build.sh           # typecheck -> esbuild -> zip to dist/chitan.xpi
npm run watch        # rebuild on change
```

`build.sh` fails the whole build on a type error; never ship around it.

## Install into Firefox

Release builds of Firefox refuse unsigned add-ons (a dropped unsigned XPI is
silently ignored — verified on 158). Two supported paths:

### 1. Dev loop — temporary add-on

Survives until Firefox restarts. GUI loading (`about:debugging` → *Load Temporary
Add-on* → `manifest.json`) is fine when a human is driving. For automation, use
Marionette, which needs Firefox started with the flag:

```sh
# quit gracefully first: `firefox --quit` is a no-op on 158, use SIGTERM
kill -TERM "$(pgrep -x firefox)"
systemd-run --user --unit=ff-marionette --collect --no-block \
  --setenv=WAYLAND_DISPLAY=wayland-1 --setenv=DISPLAY=:0 \
  --setenv=XDG_RUNTIME_DIR=/run/user/1000 \
  --setenv=DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus \
  /usr/bin/firefox --marionette
```

Then over TCP 127.0.0.1:2828 (protocol v3, `<len>:<json>`, `[0,id,cmd,params]`):

```
WebDriver:NewSession {"capabilities": {}}
Addon:Install     {"path": "/abs/path/dist/chitan.xpi", "temporary": true}
```

`Addon:Install` works from content context. Do **not** use chrome context — that
requires `-remote-allow-system-access`. Stop `ff-marionette` and relaunch plain
Firefox when done; port 2828 is unauthenticated.

### 2. Release — permanent, AMO self-distribution

Unlisted AMO signing is instant and needs no review. Credentials live in
`~/.config/chitan/amo.env` (mode `600`, JWT issuer/secret from
`addons.mozilla.org/developers/addon/api/key/`); never print them.

```sh
# 1. bump version in BOTH files — AMO rejects a duplicate version
#    manifest.json "version": "0.x"   package.json "version": "0.x.0"
# 2. keep data_collection_permissions current; AMO rejects submissions without it
# 3. build + sign
./build.sh
python3 ~/.hermes/skills/web/firefox-extension-marionette-install/scripts/amo_sign.py \
  dist/chitan.xpi --channel=unlisted --out=dist/chitan-signed.xpi
# 4. install permanently (omit "temporary"); lands in <profile>/extensions/
#    as location: app-profile, then restart Firefox for it to become active
```

AMO API gotchas, all hit for real:

- The signed file URL 404s anonymously; fetch it with `Authorization: JWT <token>`.
- After create, the add-on reports `status: incomplete` and no `current_version` —
  normal for unlisted. Read `/api/v5/addons/addon/<slug>/versions/<version>/`.
- The file URL exists right after submit but serves an **unsigned** zip while file
  `status` is `unreviewed`; it flips to `public` (signed, `META-INF/` present) ~3 min
  later. `amo_sign.py` waits for that; if downloading by hand, check for `META-INF/`.
- The upload detail no longer carries `metadata.id`; `amo_sign.py` reads the add-on
  ID from the XPI manifest. Without it the version POST goes to
  `/addons/addon/None/versions/` and AMO answers a misleading 403.
- JWTs expire after 60 s; mint a fresh one per request (validation can take longer).
- Re-posting an upload UUID after create returns 400 "already submitted".
- Unlisted add-ons get no auto-updates; each release is a resubmit + reinstall.
- `browser_specific_settings.gecko.data_collection_permissions` is mandatory for
  submissions since 2025-11-03. Current declaration: `websiteContent`,
  `personalCommunications` (the extension sends field text to the chosen LLM).

## Verify an install

Serve the repo and check the content script actually injected:

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory .
```

Open `test.html`, focus a textarea, and assert `.llm-textarea-indicator` exists
(5 on that page) and that typing produces a `.llm-suggestion-container` popover.
"Please set up your API key" is the expected popover when no key is stored.

## Facts worth remembering

- `browser.storage.local` is per add-on ID, so changing the ID loses stored API
  keys and settings. Keep `chitan@ngublag.com` stable.
- Installed state lives in `<profile>/extensions.json` (`active`, `signedState`,
  `location`); the live profile is the default one in
  `~/.mozilla/firefox/profiles.ini`.
- Public AMO listing `chitan-llm-writing-assistant` (0.1, Jan 2025,
  GUID `{450be3f2-…}`) is a separate, older add-on; the current one is unlisted.
- `pkill -f <pattern>` matches the agent's own shell command line and kills the
  tool call. Kill by explicit PID.
