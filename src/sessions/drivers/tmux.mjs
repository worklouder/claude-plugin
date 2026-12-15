// tmux, on macOS and Linux: an Agent Key selects the session's pane, moves a tmux client to it when no
// client shows it, and then brings forward the terminal that client runs in. New Chat opens a tmux
// window next to the session's. The tmux commands are the same everywhere; only reading the client's
// environment differs (/proc on Linux, ps on macOS).
import { access, constants } from "node:fs/promises";
import { sameOwner } from "../identify.mjs";
import { readEnvironment } from "../linux-processes.mjs";
import { COMMAND_OPTIONS, START_COMMAND } from "./controlled-terminal.mjs";

// The helper may start outside a shell, without Homebrew on its PATH, so macOS looks for tmux where
// Homebrew (Apple silicon, then Intel) and MacPorts install it before trying PATH.
const MAC_COMMANDS = ["/opt/homebrew/bin/tmux", "/usr/local/bin/tmux", "/opt/local/bin/tmux"];
// Fields are separated by spaces; session_group is empty for a session outside any group, which
// leaves its field empty but in place. TTYs come last.
const PANE_FORMAT = "#{session_id} #{session_group} #{window_id} #{pane_tty}";
const CLIENT_FORMAT = "#{client_activity} #{client_pid} #{client_control_mode} #{session_id} #{session_group} #{client_tty}";

// The tmux server and pane a session runs in, from the TMUX and TMUX_PANE variables tmux sets in
// every pane: TMUX is "<socket path>,<server pid>,<session index>". A program started from a tmux
// shell inherits both, so the pane is checked against the session's TTY before it's selected.
export function detectTmux(env) {
  const socket = (env.TMUX ?? "").split(",")[0];
  if (!socket.startsWith("/")) return null;
  if (!/^%[0-9]+$/.test(env.TMUX_PANE ?? "")) return null;
  return { socket, pane: env.TMUX_PANE };
}

async function isExecutable(path) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The tmux program to run on this platform. exists is replaced in tests.
export async function findTmuxCommand(platform, exists = isExecutable) {
  if (platform !== "darwin") return "tmux";
  for (const path of MAC_COMMANDS) {
    if (await exists(path)) return path;
  }
  return "tmux";
}

// Runs tmux commands against the session's own server.
function connectTmux(command, target, execute) {
  return (args) => execute(command, ["-S", target.socket, ...args], COMMAND_OPTIONS);
}

// Parses PANE_FORMAT: the tmux session the pane resolves to, that session's group, the pane's window
// and the pane's TTY.
export function parsePane(stdout) {
  const [session, group, window, tty] = stdout.trim().split(" ");
  return { session, group, window, tty };
}

// Parses list-clients with CLIENT_FORMAT, most recently active first.
export function parseClients(stdout) {
  return stdout.split("\n").filter(Boolean).map((line) => {
    const [activity, pid, controlMode, session, group, tty] = line.split(" ");
    return { activity: Number(activity), pid: Number(pid), controlMode: controlMode === "1", session, group, tty };
  }).sort((a, b) => b.activity - a.activity);
}

// Whether a client shows the pane's tmux session, directly or through a session in the same group,
// which shares its windows.
function showsPane(client, pane) {
  if (client.session === pane.session) return true;
  return Boolean(pane.group) && client.group === pane.group;
}

// Normal clients run in a terminal's tab, so they come before control-mode clients (iTerm2's tmux
// integration), which run in a gateway tab that doesn't show the pane. Otherwise most recent first.
function pickClient(clients) {
  return clients.find((client) => !client.controlMode) ?? clients[0];
}

// Selects the pane and its window, and returns { client, session }: the tmux client that now shows
// it, { pid, tty, controlMode }, and the pane's tmux session. That client runs inside the real
// terminal. When no client shows the pane's tmux session, the chosen client is moved to it. With no
// client attached at all, client is null and the pane is still selected, so attaching lands on it.
// tty is the session's own TTY ("ttys004" or "pts/7").
export async function selectTmuxPane(tmux, paneId, tty) {
  const pane = parsePane((await tmux(["display-message", "-p", "-t", paneId, PANE_FORMAT])).stdout);
  if (pane.tty !== `/dev/${tty}`) {
    throw new Error("This session doesn't run in the tmux pane it was started from, so its key can't select it.");
  }
  const clients = parseClients((await tmux(["list-clients", "-F", CLIENT_FORMAT])).stdout);
  const showing = pickClient(clients.filter((client) => showsPane(client, pane)));
  // Each session in a group has its own current window, so the window is selected in the session the
  // client shows.
  const session = showing?.session ?? pane.session;
  await tmux(["select-window", "-t", `${session}:${pane.window}`]);
  await tmux(["select-pane", "-t", paneId]);
  if (showing) return { client: showing, session: pane.session };
  if (!clients.length) return { client: null, session: pane.session };
  const client = pickClient(clients);
  await tmux(["switch-client", "-c", client.tty, "-t", pane.session]);
  return { client, session: pane.session };
}

// Parses `tmux show-environment -g`: one NAME=value per line, and -NAME for a variable tmux removes.
// It holds the environment tmux's server started with, which names the terminal tmux was started from.
export function parseTmuxEnvironment(stdout) {
  const environment = {};
  for (const line of stdout.split("\n")) {
    const separator = line.indexOf("=");
    if (line.startsWith("-") || separator < 1) continue;
    environment[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return environment;
}

// No terminal shows tmux, for example after its window was closed, which detaches tmux but keeps
// every session in it running. A new window in the terminal tmux was started from attaches to the
// session, which shows the pane just selected. attachInTerminal({ environment, argv }, tools) opens it.
async function attachInNewWindow(tmux, attachInTerminal, { command, socket, session }, tools) {
  const environment = parseTmuxEnvironment((await tmux(["show-environment", "-g"])).stdout);
  const argv = [command, "-S", socket, "attach-session", "-t", session];
  try {
    await attachInTerminal({ environment, argv }, tools);
  } catch (error) {
    const name = (await tmux(["display-message", "-p", "-t", session, "#{session_name}"])).stdout.trim();
    throw new Error(`No terminal shows this tmux session. Run \`tmux attach -t ${name}\` to show it. ${error.message}`, { cause: error });
  }
}

// New Chat: a new tmux window right after the session's, in its folder, running claude. new-window
// takes a window, not a pane, so the pane's window is looked up first.
export async function openTmuxWindow(tmux, pane, cwd) {
  const window = (await tmux(["display-message", "-p", "-t", pane, "#{window_id}"])).stdout.trim();
  const created = (await tmux(["new-window", "-a", "-t", window, "-c", cwd, "-P", "-F", "#{pane_id}"])).stdout.trim();
  await tmux(["send-keys", "-t", created, START_COMMAND, "Enter"]);
}

// Where each variable starts in `ps -E` output: a space, then its name and "=".
const VARIABLE_START = / ([A-Za-z_][A-Za-z0-9_]*)=/g;

// Parses `ps -E -o command=`, which prints the command line followed by the environment, given the
// command line alone from `ps -o command=`. The command line is removed first, so its own arguments
// can't pass for variables. A value runs until the next " NAME=", so it can contain spaces. Returns
// null when the two don't line up, for example because the process changed in between.
export function parsePsEnvironment(withEnvironment, commandLine) {
  const text = withEnvironment.replace(/\n$/, "");
  const command = commandLine.replace(/\n$/, "");
  if (!command || !text.startsWith(command)) return null;
  const variables = text.slice(command.length);
  const starts = [...variables.matchAll(VARIABLE_START)];
  const environment = {};
  starts.forEach((start, index) => {
    const next = starts[index + 1];
    let end = variables.length;
    if (next) end = next.index;
    environment[start[1]] = variables.slice(start.index + start[0].length, end);
  });
  return environment;
}

// The environment a tmux client was started with, which names the terminal it runs in, or null when
// it can't be read. macOS has no /proc; ps shows the environment of the user's own processes.
async function readClientEnvironment(pid, platform, execute) {
  if (platform === "linux") return readEnvironment(pid);
  const options = { env: { ...process.env, LC_ALL: "C" }, timeout: 1000 };
  try {
    const command = await execute("/bin/ps", ["-ww", "-p", String(pid), "-o", "command="], options);
    const withEnvironment = await execute("/bin/ps", ["-E", "-ww", "-p", String(pid), "-o", "command="], options);
    return parsePsEnvironment(withEnvironment.stdout, command.stdout);
  } catch {
    return null;
  }
}

function commandFailure(error) {
  if (error.code === "ENOENT") return new Error("The tmux command was not found.");
  return error;
}

async function isStillRunning(session, ownerLookup) {
  return sameOwner(await ownerLookup(session.owner.pid), session.owner);
}

// Where the session is in tmux, recorded by the hook. Without it, no pane can be selected.
function hasTarget(session) {
  const target = session.target;
  return typeof target?.socket === "string" && typeof target.pane === "string";
}

function checkTarget(session) {
  if (!hasTarget(session)) {
    throw new Error("The plugin didn't record where this session is in tmux. Send a prompt in it, then try again.");
  }
}

// The tmux app's focus and open on one platform, for apps.mjs.
// focusClient({ owner, environment, controlMode }, tools) brings forward the terminal a tmux client
// runs in, and attachInTerminal({ environment, argv }, tools) opens a window running argv in the
// terminal that environment names. findCommand is replaced in tests.
export function createTmuxDriver(platform, { focusClient, attachInTerminal }, findCommand = findTmuxCommand) {
  return {
    async focus(session, tools) {
      const { ownerLookup, execute } = tools;
      if (!await isStillRunning(session, ownerLookup)) throw new Error("That Claude Code session has closed.");
      checkTarget(session);
      const command = await findCommand(platform);
      const tmux = connectTmux(command, session.target, execute);
      const { client, session: tmuxSession } = await selectTmuxPane(tmux, session.target.pane, session.owner.tty).catch((error) => {
        throw commandFailure(error);
      });
      const attach = () => attachInNewWindow(tmux, attachInTerminal, { command, socket: session.target.socket, session: tmuxSession }, tools);
      if (!client) {
        await attach();
        return;
      }
      // tmux lists a client for a few seconds after its terminal window closed, until the client
      // exits. Its tab is gone by then, so a client that has exited or can't come forward is
      // replaced by a new window.
      const owner = await ownerLookup(client.pid);
      if (!owner) {
        await attach();
        return;
      }
      // An unreadable environment leaves only the pane selected.
      const environment = await readClientEnvironment(client.pid, platform, execute);
      if (!environment) return;
      try {
        await focusClient({ owner, environment, controlMode: client.controlMode }, tools);
      } catch (error) {
        await attach().catch(() => {
          throw new Error(`Selected the session's tmux pane, but its terminal didn't come forward. ${error.message}`, { cause: error });
        });
      }
    },
    async open(session, { ownerLookup, execute }) {
      if (!session.cwd || !await isStillRunning(session, ownerLookup)) {
        throw new Error("Select an active Claude Code session first.");
      }
      checkTarget(session);
      const tmux = connectTmux(await findCommand(platform), session.target, execute);
      await openTmuxWindow(tmux, session.target.pane, session.cwd).catch((error) => {
        throw commandFailure(error);
      });
    },
  };
}
