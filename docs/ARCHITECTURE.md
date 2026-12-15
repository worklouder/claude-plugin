# Architecture

Work Louder for Claude Code connects Claude Code sessions to a Work Louder device through the Work
Louder Input app. Each Agent Key shows one session's state and brings it forward when pressed.

## Processes

Three kinds of process run the same entry point, `src/main.mjs`, through `scripts/worklouder`:

| Process | Started by | Lives | Code |
|---|---|---|---|
| **Hook** | Claude Code, on every event in `hooks/hooks.json` | One event, then exits | `src/hook/` |
| **Command** | You, or a skill: `/worklouder:setup`, `/worklouder:status`, `scripts/worklouder …` | One command, then exits | `src/cli/` |
| **Helper** | The first hook or command that finds no helper running | Until idle for 90 s, until `port.json` names another port, or until a hook from a newer plugin version replaces it | `src/helper/` |

Hooks and commands only report and ask. The helper keeps all state, talks to Input, and acts on key
presses. There is never more than one helper.

The helper stops itself when idle only when no session holds a key. It also stops, sessions or not,
within 5 s of `port.json` naming another port, and the next event starts a helper there. A stopped Claude Desktop session keeps its key
until it is archived or deleted, so the helper keeps running after Claude Desktop quits: the key must keep
its light and reopen the session when pressed.

```
 Claude Code (terminal or Claude Desktop)
        │ hook event (stdin JSON + environment)
        ▼
 ┌──────────────┐  callHelper("event")   ┌──────────────────────────────┐  WebSocket   ┌───────────┐
 │ hook process │ ─────────────────────► │            helper            │ ◄──────────► │ Input app │ ◄─► device
 └──────────────┘    HTTP on 127.0.0.1   │ sessions · lights · keys     │              └───────────┘
 ┌──────────────┐  callHelper("status") │ setup server · maintenance   │
 │ command      │ ─────────────────────► │                              │ ── AppleScript ──► Terminal / iTerm2 / Ghostty
 └──────────────┘                        │                              │ ── claude:// ────► Claude Desktop
                                         │                              │ ── desktop tool ─► terminal window (Linux)
 ┌──────────────┐  /setup/api/*          │                              │
 │ setup page   │ ─────────────────────► │                              │
 │ (browser)    │   token from the URL   └──────────────────────────────┘
 └──────────────┘
```

## How a process starts

The JavaScript never calls the shell scripts. Claude Code runs the shell script, and the script picks a
Node.js and runs `src/main.mjs` with it. A script has to come first because `main.mjs` can't choose
the Node.js it is already running on.

| Process | Chain |
|---|---|
| Hook | Claude Code → `hooks/hooks.json` → `scripts/worklouder hook` → `src/main.mjs hook` → `src/hook/hook.mjs` |
| Skill command | `/worklouder:setup`, `/worklouder:status` or `/worklouder:port` → `skills/*/SKILL.md` → `scripts/worklouder setup` (or `status`, `port`) → `src/main.mjs` → `src/cli/commands.mjs` |
| Terminal command | You → `scripts/worklouder device 2` (or `add-layer`) → `src/main.mjs` → `src/cli/commands.mjs` |
| Helper | `callHelper()` in `src/shared/helper-connection.mjs` → `node src/main.mjs serve` → `src/helper/helper.mjs` |

The helper skips `scripts/worklouder`: it is started with the same Node.js as the hook or command that
started it, which the script has already checked.

### Choosing Node.js (`scripts/worklouder`)

1. It reads the pinned version from `scripts/node-runtime`, a settings file both scripts load with `.`.
2. It tries `WORKLOUDER_NODE_PATH` or `node` on PATH, then the plugin's own copy in
   `<data folder>/runtime/v<version>/bin/node`. `src/main.mjs` exits with code 3 on Node.js older than
   22.4, before reading any input, and the script then tries the next one.
3. If neither works, it starts `scripts/install-node` in the background:
   - a hook exits at once, so Claude Code never waits, and that event is lost;
   - a command says Node.js is downloading and to try again in a minute.

### Downloading Node.js (`scripts/install-node`)

1. It exits if the pinned version is already installed.
2. It takes a `runtime/.lock` folder so only one download runs. A lock older than 15 minutes was left by a
   download that died, and is replaced.
3. After a failure, hooks wait an hour before trying again (`runtime/.failed`); commands pass `--now`.
4. It downloads the build for the hardware from nodejs.org (`darwin-*` on macOS, `linux-*` on Linux),
   checks its SHA-256 (`shasum` on macOS, `sha256sum` on Linux), extracts `bin/node`, and checks that it runs.
5. It installs it, removes older versions, and runs `src/main.mjs onboard` with it to open first-run
   setup, because the session that needed it started without Node.js.

## Source layout

```
src/
  main.mjs                  entry point: Node.js version check, then hook | serve | command

  hook/hook.mjs             one hook event → identify the session → send it to the helper

  cli/
    commands.mjs            setup | onboard | status | device <id> | add-layer
    print-status.mjs        what status prints
    open-setup.mjs          asks the helper for a setup URL and opens the browser

  helper/
    helper.mjs              builds the parts below and connects them; start and stop
    commands.mjs            answers hooks and commands (event, status, device, add-layer, setup-url)
    keys.mjs                Agent Keys, joystick and New Chat
    lights.mjs              redraws the Agent Key lights after a change
    setup-server.mjs        the setup page and its API
    maintenance.mjs         every 5 s: drop dead sessions, free archived desktop sessions, idle and port-change shutdown
    resources.mjs           loads the setup page, the two layers and the plugin version

  sessions/
    events.mjs              which hook events are tracked and the state each one sets
    identify.mjs            which session a hook event belongs to, and where it runs
    sessions.mjs            the session list: the rules for slots and state, no system calls
    apps.mjs                each app a session can run in, its driver on each platform, and what keys, status and setup do for it
    open-session.mjs        bring a session forward or open a new one, through the app's driver for this platform
    linux-processes.mjs     Linux: a process's TTY, start time and parents, from /proc
    desktop-sessions.mjs    Claude Desktop's session files: when a desktop session was archived or deleted
    drivers/                one way each to reach an app: focus(session, tools), open(session, tools), and launch(...) where it can open a window running a command
      applescript.mjs         macOS: Terminal, iTerm2 and Ghostty, by the tab's TTY
      claude-desktop.mjs      macOS: Claude Desktop, through claude:// links
      kitty.mjs               macOS and Linux: kitty's remote control
      wezterm.mjs             macOS and Linux: wezterm cli
      konsole.mjs             Linux: Konsole's D-Bus API
      ghostty-gtk.mjs         Linux: Ghostty's GTK actions over D-Bus
      controlled-terminal.mjs the steps the four above share: check the session, select its tab, raise the window
      linux-window.mjs        Linux: raise a terminal's window on GNOME, KDE, Hyprland, Sway or X11
      tmux.mjs                macOS and Linux: tmux panes, then the terminal its client runs in, through that app, or a new window that attaches when none is

  device/device.mjs         the Input connection: pairing, device choice, lights, layers, key presses

  shared/
    locations.mjs           the data folder, its files, and the helper's default port
    private-files.mjs       reading and writing files only this user can read
    helper-port.mjs         the helper's port: the default, or the user's choice in port.json
    helper-connection.mjs   callHelper and stopHelper (hooks and commands) and listen (helper)
    plugin-version.mjs      this code's plugin version, to replace a helper from an older one

resources/
  claude-cli-layer.json     the Claude-CLI device layer
  claude-desktop-layer.json the Claude-Desktop device layer
  setup/                    the setup page
```

## One hook event, step by step

1. Claude Code runs `scripts/worklouder hook`. The script picks a Node.js, sets `WORKLOUDER_OWNER_PID`
   to the Claude Code process, and runs `src/main.mjs hook`.
2. `hook/hook.mjs` reads the event and runs `ps` on that process for its TTY and start time (on Linux it
   reads `/proc/<pid>/stat` instead, and checks whether the desktop can raise windows).
3. `sessions/identify.mjs` decides whether the event is tracked, and where the session runs: a
   terminal app (from `TERM_PROGRAM`; on Linux, `linuxWindowOnly` when the desktop can raise windows) or Claude Desktop (from `CLAUDE_CODE_ENTRYPOINT` and
   `CLAUDE_CODE_HOST_SESSION_ID`).
4. `callHelper("event")` sends it to the helper, starting the helper first if needed. If the running
   helper reports an older plugin version than the hook's own, or none, the hook stops it and starts a new
   one first (see [Plugin updates](#plugin-updates)).
5. The helper's `Sessions.receive()` updates the session, and the lights redraw. A subagent's event
   updates only its parent session's list of live subagents: while any runs the key stays blue, or amber
   when one waits on a prompt, unless the session itself is waiting or failed.
6. If this is the session's first event and first-run setup hasn't been shown for its layer type, the
   helper's answer carries a setup URL, and the hook opens it in the browser.

## Plugin updates

Hooks run the updated code as soon as Claude Code loads the new plugin version, but a running helper keeps
the code it started with, and with sessions open it doesn't stop on its own. An old helper would misread
what newer hooks send: before subagent events existed, it would have applied a subagent's `Stop` to the
parent session. So `ping` answers with the helper's plugin version (from `.claude-plugin/plugin.json`), and
`callHelper()` stops a helper older than its own code and starts a new one
(`shared/plugin-version.mjs`, `shared/helper-connection.mjs`).

- **Only older helpers are replaced.** Sessions started before an update may keep running the old
  version's hooks. They keep using the newer helper, which must accept what older hooks send. If either
  version replaced the other's helper, the two would take turns and every event would lose the session list.
- **Replacing a helper forgets its sessions.** Each comes back with its next event, as after a crash.
  A Claude Desktop session that stopped meanwhile has no process to send one; it takes a key again on its
  next prompt.
- **A helper from before versions were reported** sends none, which counts as older.
- **Working from the repo:** the version doesn't change with each edit, so stop the helper after a change
  yourself, as before.

## One key press, step by step

1. Input sends `keyTriggered` with the key's identifier, such as `claude.agent.3`.
2. `device.mjs` passes it on if it came from the selected device.
3. `helper/keys.mjs` counts it once and queues it.
4. `sessions/open-session.mjs` looks up the session's app in `sessions/apps.mjs`, takes how that app
   is reached on this platform, and brings the session forward: AppleScript for a terminal tab on macOS,
   a `claude://code/continue` link for Claude Desktop, the terminal's own interface for kitty, WezTerm,
   Konsole and Ghostty on Linux, or the desktop's tool for any other Linux terminal's window. An app
   with nothing for this platform shows lights only.

## Where state lives

| State | Where | Lost when |
|---|---|---|
| Sessions, selected session, last action | Helper memory | The helper stops; hooks rebuild it as sessions send events |
| Setup page tokens | Helper memory | The helper stops; reopen setup |
| Input credentials, chosen device, layers added, first-run setups done | `settings.json` in the data folder | Never; delete the file to start over |
| Helper pid, command token and bound port | `runtime.json` in the data folder | Replaced by each new helper |
| The user's choice of helper port | `port.json` in the data folder | `/worklouder:port default` removes it |
| Node.js downloaded by the plugin | `runtime/` in the data folder | Never |

The data folder is `~/Library/Application Support/Work Louder/Claude Code` on macOS and
`$XDG_DATA_HOME/work-louder/claude-code` (normally `~/.local/share/work-louder/claude-code`) on Linux, or
`WORKLOUDER_STATE_DIR`. `scripts/state-dir` and `shared/locations.mjs` must pick the same folder.

## How Claude Desktop sessions behave

Found by probing Claude Desktop 4.29.0 (Claude Code 2.1.309) with temporary hooks. The desktop code is
built on these, so check them again after a major app update.

- **Hooks run in local desktop Code sessions,** from user settings and installed plugins alike. Each session
  runs its own `claude` process without a TTY. Hooks see `CLAUDE_CODE_ENTRYPOINT=claude-desktop` and
  `CLAUDE_CODE_HOST_SESSION_ID=local_…`, the ID the app's links use. Subagent events carry `agent_id`.
- **The app starts spare sessions** that fire SessionStart but may never get a prompt, so a desktop session
  takes a key on its first prompt, and first-run setup opens then too.
- **The process comes and goes; the session stays.** Quitting the app, its silent background updates, and
  memory pressure end every session's process with SessionEnd while the session stays in the sidebar.
  Opening the session again shows its transcript, and its next prompt starts a new process. So a desktop
  key is kept, marked stopped, until the session itself is gone.
- **`/clear` starts a new conversation in a new process** for the same sidebar session: a new session id with
  the same `local_…` ID. The new conversation takes over the session's key.
- **Archiving and deleting** are the only ways a session is really gone. Archiving keeps the session file
  and sets `isArchived` about a second after SessionEnd reaches the hook; deleting removes the file.
  SessionEnd's reason is "other" in every case, so the plugin reads the file instead
  (`Sessions.releaseArchived`).
- **Links:**
  - `claude://code/continue?session=local_…` opens that exact session, and relaunches the app if needed.
    It is undocumented; it backs the app's "Continue Last Claude Code Session" menu item.
  - `claude://code/new?folder=…` opens a new session in that folder with no dialog.
  - Both need `open -b com.anthropic.claudefordesktop` afterwards, or macOS leaves the previous app in front.
- **Keys in the app:** Page Up/Down and Escape work, and Escape leaves the same transcript as the Deny
  button. Enter, Up/Down, Option+P, typed `/diff` and Space do nothing, so the Claude-Desktop layer uses
  Cmd+Enter (approve), Cmd+Shift+I (model menu), Cmd+Shift+D (diff pane) and Cmd+D (dictation). There is no
  keyboard way to move between a prompt's options, so the encoder keeps Up/Down and Enter.
- **Declining a permission prompt sends no hook event,** so the key stays amber until the next event.

## How subagents behave

Found by logging hook events in Claude Code 2.1.332 and by watching the helper's status while subagents
ran and were stopped. Subagent handling in `sessions/sessions.mjs` is built on these, so check them again
after a major Claude Code update.

- **Subagents run in the background by default.** The main turn ends with Stop a second or two after the
  Agent tool starts one, while the subagent keeps working. This is why a session's key follows its
  subagents and not only its own events.
- **A subagent's events carry the parent's `session_id` plus its own `agent_id`.** SubagentStart arrives
  as the subagent starts, then its PostToolUse events, all from the parent's process.
- **SubagentStop ends a turn, not the subagent.** A subagent sends it when it hands back to the main
  thread, even while a shell or monitor it started keeps running and may wake it again. A later event from
  the same subagent counts as working again: only events older than the stop are refused.
- **Stopping a subagent mid-work sends nothing.** Pressing Esc, or `x` in the agent list, sends no
  SubagentStop. The key stays blue until `AGENT_STALE_MS` (15 minutes) after the subagent's last tool
  finished; this was measured to the second. Stopping a subagent that has already handed back sends nothing
  either, which is harmless.
- **Esc at an idle main prompt doesn't touch background subagents.**
- **An internal agent sends SubagentStop after most turns,** with an empty `agent_type` and no SubagentStart
  before it, probably the one that suggests the next prompt. It only adds an entry to the session's
  stopped subagents.
- **A subagent reporting back fires UserPromptSubmit on the main thread,** though nobody typed, after the
  subagent's own SubagentStop. The prompt starts with `<agent-message from="<agent id>">` when a subagent
  hands back and with `<task-notification>` when a fork finishes. The hook checks only that start and
  sends `notification: true`, never the text (`sessions/identify.mjs`). Such a prompt sets the session
  working, but doesn't select its key or demote its waiting subagents.
- **A session reads its plugin's hooks when it starts.** A session started before SubagentStart and
  SubagentStop were in `hooks/hooks.json` still sends its subagents' tool events when the plugin runs from
  a working copy, but never their stops, so each subagent holds the key blue for `AGENT_STALE_MS`. Start a
  new session after changing `hooks/hooks.json`.

## Assumptions that can break

Each of these is outside the plugin's control. If one changes, this is what happens.

| Assumption | Where | If it breaks |
|---|---|---|
| The helper's port (40000–48999, derived from the data folder path, or the one in `port.json`) is free | `shared/locations.mjs`, `shared/helper-port.mjs` | The helper can't start, so nothing on the device works. Commands say "Port N is used by another app" and point to `/worklouder:port <number>`; hooks fail silently. There is no automatic fallback port. |
| Input listens on port 19147 (or `WORKLOUDER_INPUT_PORT`) | `device/device.mjs` | Setup can't pair; status shows Input disconnected. |
| Node.js 22.4 or later is available, or can be downloaded | `scripts/worklouder`, `scripts/install-node` | Hooks do nothing until Node.js is installed. |
| `ps -o tty=,lstart=` output format | `sessions/identify.mjs` | No session is recognised; keys stay dark. |
| Linux: `/proc/<pid>/stat` field layout, and pseudo-terminals on device majors 136–143 | `sessions/linux-processes.mjs` | No session is recognised; keys stay dark. |
| Linux: the terminal's window belongs to a process above the session (not a separate server process) | `sessions/drivers/linux-window.mjs` | The key reports that the window could not be found. |
| kitty remote control (macOS and Linux), and on Linux `wezterm cli`, Konsole's D-Bus API and Ghostty's GTK actions (`present-surface`, `new-tab`), and the variables each sets in the shell | `sessions/drivers/` (`kitty.mjs`, `wezterm.mjs`, `konsole.mjs`, `ghostty-gtk.mjs`) | That terminal falls back to raising its window, or the key reports the terminal's error. |
| tmux `list-clients` and `display-message` formats, `show-environment -g` naming the terminal tmux was started from, and the `TMUX`/`TMUX_PANE` variables | `sessions/drivers/tmux.mjs` | tmux sessions show lights only, or the key reports tmux's error. |
| Linux: the Window Calls extension's `List` and `Activate` methods | `sessions/drivers/linux-window.mjs` | GNOME Wayland sessions show lights only, or report that the extension needs an update. |
| Terminal, iTerm2 and Ghostty AppleScript dictionaries expose each tab's TTY | `sessions/drivers/applescript.mjs` | Agent Keys can't bring tabs forward; the error names the app. Ghostty needs 1.4 or later. |
| Claude Desktop sets `CLAUDE_CODE_ENTRYPOINT=claude-desktop` and `CLAUDE_CODE_HOST_SESSION_ID=local_…` for hooks | `sessions/identify.mjs` | Desktop sessions are ignored (no TTY), so they get no keys. |
| `claude://code/continue?session=…` opens a specific session. **Undocumented**: it backs the app's "Continue Last Claude Code Session" menu item | `sessions/drivers/claude-desktop.mjs` | Agent Keys stop switching Claude Desktop sessions. |
| Claude Desktop keeps sessions in `~/Library/Application Support/Claude/claude-code-sessions/<account>/<org>/local_….json` with `isArchived` | `sessions/desktop-sessions.mjs` | Archived or deleted desktop sessions keep their keys until the helper restarts. |
| Claude Desktop writes `isArchived` within 2 s of SessionEnd | `sessions/sessions.mjs` (`ARCHIVE_DELAY`) | No harm: the next check, 5 s later, sees it. |
| Claude Desktop's keyboard shortcuts (Cmd+Enter, Cmd+Shift+I, Cmd+Shift+D, Cmd+D) | `resources/claude-desktop-layer.json` | Those keys on the Claude-Desktop layer stop working. |
| Claude Code's notification prompts start with `<agent-message` or `<task-notification` | `sessions/identify.mjs` | A subagent reporting back selects its session's key and clears its waiting subagents' amber. |
| A subagent stopped mid-work sends no SubagentStop, and its working events come within 15 minutes of each other | `sessions/sessions.mjs` (`AGENT_STALE_MS`) | A stopped subagent keeps its session's key blue for up to 15 minutes; a subagent quiet for longer drops off the key while it still works. |
| Input reports a release and then a click for one press | `helper/keys.mjs` | A key could act twice, or not at all. |
