// Works out which Claude Code session a hook event belongs to, and where that session runs:
// a terminal tab (found by its TTY) or Claude Desktop (found by its local_ session ID).
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { AGENT_EVENT_STATES, EVENT_STATES } from "./events.mjs";
import { readLinuxOwner } from "./linux-processes.mjs";
import { detectGhosttyGtk } from "./drivers/ghostty-gtk.mjs";
import { detectKitty } from "./drivers/kitty.mjs";
import { detectKonsole } from "./drivers/konsole.mjs";
import { detectTmux } from "./drivers/tmux.mjs";
import { detectWezterm } from "./drivers/wezterm.mjs";

const run = promisify(execFile);
// macOS names pseudo-terminals ttys007, Linux names them pts/7.
export const TTY = /^(?:ttys[0-9]+|pts\/[0-9]+)$/;
export const SESSION_ID = /^[\w-]{1,128}$/;
export const AGENT_ID = /^[\w-]{1,128}$/;
// Claude Desktop names each Code session local_<uuid> and passes it to hooks as CLAUDE_CODE_HOST_SESSION_ID.
const DESKTOP_ID = /^local_[A-Za-z0-9-]{1,64}$/;
const TERMINALS = new Map([
  ["Apple_Terminal", "terminal"],
  ["iTerm.app", "iterm2"],
  ["ghostty", "ghostty"],
]);
// Terminals the plugin selects tabs in through their own interface, checked in this order on each
// platform: each app's key in APPS and its
// driver's detect(env), which returns where the session is in the terminal (target) or null.
const LINUX_TERMINALS = [
  ["kitty", detectKitty],
  ["wezterm", detectWezterm],
  ["konsole", detectKonsole],
  ["ghostty", detectGhosttyGtk],
];
const MAC_TERMINALS = [
  ["kitty", detectKitty],
  ["wezterm", detectWezterm],
];

// Parses `ps -o tty=,lstart=`. Claude Desktop runs each session's process without a TTY, so tty is null then.
export function parseOwner(pid, stdout) {
  const [tty, ...started] = stdout.trim().split(/\s+/);
  if (started.length !== 5) return null;
  let ownTty = null;
  if (TTY.test(tty)) ownTty = tty;
  return { pid, tty: ownTty, started: started.join(" ") };
}

// The process that owns a session: its pid, TTY and start time. The start time tells a reused pid apart.
// Linux reads /proc instead of running ps.
export async function readOwner(pid, platform = process.platform) {
  if (!Number.isSafeInteger(pid) || pid < 2) return null;
  if (platform === "linux") return readLinuxOwner(pid);
  try {
    const { stdout } = await run("/bin/ps", ["-p", String(pid), "-o", "tty=,lstart="], {
      env: { ...process.env, LC_ALL: "C" },
      timeout: 400,
    });
    return parseOwner(pid, stdout);
  } catch {
    // The session may have exited before the hook ran.
    return null;
  }
}

export function sameOwner(a, b) {
  return a?.pid === b.pid && a.tty === b.tty && a.started === b.started;
}

export function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to someone else.
    return error.code !== "ESRCH";
  }
}

export function isDesktop(env = process.env) {
  return env.CLAUDE_CODE_ENTRYPOINT === "claude-desktop";
}

export function isDesktopId(value) {
  return typeof value === "string" && DESKTOP_ID.test(value);
}

// The terminal a session runs in, from the variables each terminal sets in its shell: { app, target },
// or null when it's none of them.
function detectControlledTerminal(env, terminals) {
  for (const [app, detect] of terminals) {
    const target = detect(env);
    if (target) return { app, target };
  }
  return null;
}

// Inside tmux the TTY belongs to tmux, not to a tab, so the session's pane is selected instead
// (drivers/tmux.mjs). tmux comes first: in tmux inside GNU screen the pane can still be selected. In
// screen inside tmux the pane's TTY isn't the session's, which the key reports. Inside GNU screen
// alone the session shows lights only.
// On Linux, kitty, WezTerm, Konsole and Ghostty select the session's tab and keep where it is in target.
// In other terminals the window is raised when the desktop allows it (host.windows): the
// "linuxWindowOnly" app in apps.mjs. On macOS kitty and WezTerm also select the session's tab; the
// other macOS terminals are found from TERM_PROGRAM.
// apps.mjs also uses it for the terminal a tmux client runs in, from the client's environment.
export function detectTerminalApp(env, host) {
  const tmux = detectTmux(env);
  if (tmux) return { app: "tmux", target: tmux };
  if (env.TMUX || env.STY) return { app: null };
  if (host.platform === "linux") {
    const terminal = detectControlledTerminal(env, LINUX_TERMINALS);
    if (terminal) return terminal;
    if (host.windows) return { app: "linuxWindowOnly" };
    return { app: null };
  }
  // kitty doesn't set TERM_PROGRAM, and a terminal started from another terminal's shell inherits that
  // terminal's, so each terminal's own variables come first.
  const terminal = detectControlledTerminal(env, MAC_TERMINALS);
  if (terminal) return terminal;
  return { app: TERMINALS.get(env.TERM_PROGRAM) ?? null };
}

// Events the plugin ignores: cloud sessions and background jobs.
function isIgnored(raw, env) {
  if (env.CLAUDE_CODE_REMOTE === "true") return true;
  // Background sessions have a TTY but no terminal tab. Claude Code removes CLAUDE_CODE_SESSION_KIND
  // from the hook environment, so the job directory identifies them instead.
  return Boolean(env.CLAUDE_JOB_DIR);
}

// The subagent an event comes from, or undefined for the main thread. A null or empty agent_id
// means the main thread, the same as none.
function readAgentId(raw) {
  const agent = raw?.agent_id;
  if (agent === undefined || agent === null || agent === "") return undefined;
  return agent;
}

function isValidAgentId(agent) {
  return typeof agent === "string" && AGENT_ID.test(agent);
}

// Whether the event is one the plugin tracks, for the main thread or for a subagent.
function isTrackedEvent(event, agent) {
  if (agent === undefined) return EVENT_STATES.has(event);
  return isValidAgentId(agent) && AGENT_EVENT_STATES.has(event);
}

// Whether sending `update` may start a helper when none runs. Ending a session never does: with no
// helper there's nothing to end. Neither does a subagent's stop: a helper that doesn't know the session
// ignores it, and an internal agent sends one after most turns.
export function mayStartHelper(update) {
  if (update.event === "SessionEnd") return false;
  if (update.agent === undefined) return true;
  return Boolean(AGENT_EVENT_STATES.get(update.event));
}

// Turns a hook's stdin JSON into the event the helper receives, or null when the event isn't tracked.
//   { id, event, at, owner, cwd, app, desktopId?, target?, agent?, notification? }
// agent is set for a subagent's event; the session is its parent's. notification is set on a
// UserPromptSubmit that Claude Code sent for a subagent, not one the user typed.
// app is a key of APPS (apps.mjs), or null for a session that shows lights only. kitty and WezTerm
// and tmux (macOS and Linux), and Konsole and Ghostty on Linux, come with target: where the session is in them.
// host.windows says whether the session's desktop can raise windows (Linux only).
export function hookEvent(raw, owner, env = process.env, at = Date.now(), host = { platform: process.platform, windows: false }) {
  if (!owner || isIgnored(raw, env)) return null;
  const { session_id: id, hook_event_name: event } = raw ?? {};
  if (typeof id !== "string" || !SESSION_ID.test(id)) return null;
  const agent = readAgentId(raw);
  if (!isTrackedEvent(event, agent)) return null;
  if (event === "PreToolUse" && raw.tool_name !== "AskUserQuestion") return null;
  const update = describeSession(raw, owner, env, host, { id, event, at });
  if (update && agent !== undefined) update.agent = agent;
  if (update && event === "UserPromptSubmit" && isNotificationPrompt(raw.prompt)) update.notification = true;
  return update;
}

// Claude Code passes a subagent's hand-back (<agent-message …>) and a finished task's notice
// (<task-notification>) to the main thread as a prompt, though nobody typed it. Only this yes or no
// leaves the hook, never the prompt's text.
const NOTIFICATION_PROMPT = /^\s*<(?:agent-message|task-notification)[\s>]/;

function isNotificationPrompt(prompt) {
  return typeof prompt === "string" && NOTIFICATION_PROMPT.test(prompt);
}

function describeSession(raw, owner, env, host, { id, event, at }) {
  let cwd = null;
  if (typeof raw.cwd === "string" && raw.cwd.startsWith("/")) cwd = raw.cwd;

  if (isDesktop(env)) {
    const desktopId = env.CLAUDE_CODE_HOST_SESSION_ID;
    if (!isDesktopId(desktopId)) return null;
    return { id, event, at, owner, cwd, app: "desktop", desktopId };
  }
  // A process without a TTY outside Claude Desktop, such as claude -p in a script, has no tab to show.
  if (!owner.tty && event !== "SessionEnd") return null;
  const { app, target } = detectTerminalApp(env, host);
  if (target) return { id, event, at, owner, cwd, app, target };
  return { id, event, at, owner, cwd, app };
}
