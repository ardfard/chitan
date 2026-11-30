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

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:46cd31e7 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   bd dolt push
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->

<!-- BEGIN BEADS CODEX SETUP: generated by bd setup codex -->
## Beads Issue Tracker

Use Beads (`bd`) for durable task tracking in repositories that include it. Use the `beads` skill at `.agents/skills/beads/SKILL.md` (project install) or `~/.agents/skills/beads/SKILL.md` (global install) for Beads workflow guidance, then use the `bd` CLI for issue operations.

### Quick Reference

```bash
bd ready                # Find available work
bd show <id>            # View issue details
bd update <id> --claim  # Claim work
bd close <id>           # Complete work
bd prime                # Refresh Beads context
```

### Rules

- Use `bd` for all task tracking; do not create markdown TODO lists.
- Run `bd prime` when Beads context is missing or stale. Codex 0.129.0+ can load Beads context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep persistent project memory in Beads via `bd remember`; do not create ad hoc memory files.

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/core-concepts/sync-concepts.md for details and anti-patterns.
<!-- END BEADS CODEX SETUP -->
