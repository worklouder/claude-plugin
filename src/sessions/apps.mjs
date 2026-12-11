// Every app a Claude Code session can run in, and what the plugin does for each: its name, how an
// Agent Key brings a session forward, how New Chat opens a new one, and what status and key reports say.
// A session's app is one of these keys, or null when the session shows lights only (see identify.mjs).
//
// Each app has:
//   name                         shown in errors and reports
//   layer                        the device layer setup offers for it: "cli" or "desktop"
//   firstEvent                   the hook event that opens first-run setup for it
//   platforms                    the driver (drivers/) that reaches the app on each operating system:
//                                { darwin?, linux? }, each { focus(session, tools), open(session, tools) }.
//                                tools is { name, ownerLookup, execute }. An app without the current
//                                platform shows lights only there.
//   describeSelection(session)   what the key reports after focus
//   describePlace(slot)          where /worklouder:status says the session runs
import { APPLE_SCRIPT } from "./drivers/applescript.mjs";
import { CLAUDE_DESKTOP } from "./drivers/claude-desktop.mjs";
import { GHOSTTY_GTK } from "./drivers/ghostty-gtk.mjs";
import { KITTY_LINUX, KITTY_MAC } from "./drivers/kitty.mjs";
import { KONSOLE_LINUX } from "./drivers/konsole.mjs";
import { createMacAppActivation } from "./drivers/controlled-terminal.mjs";
import { LINUX_WINDOW } from "./drivers/linux-window.mjs";
import { createTmuxDriver } from "./drivers/tmux.mjs";
import { WEZTERM_LINUX, WEZTERM_MAC } from "./drivers/wezterm.mjs";
import { detectTerminalApp } from "./identify.mjs";

// A terminal: the session's own tab is brought forward, and New Chat opens a tab next to it.
function createTerminalApp(name, platforms) {
  return {
    name,
    layer: "cli",
    firstEvent: "SessionStart",
    platforms,
    describeSelection: (session) => `Selected ${session.owner.tty} in ${name}.`,
    describePlace: (slot) => slot.tty,
  };
}

const desktopApp = {
  name: "Claude Desktop",
  layer: "desktop",
  // Claude Desktop starts spare sessions when it launches, so a desktop session's first event is its
  // first prompt, not SessionStart.
  firstEvent: "UserPromptSubmit",
  platforms: { darwin: CLAUDE_DESKTOP },
  describeSelection: () => "Selected a session in Claude Desktop.",
  describePlace: (slot) => {
    if (slot.stopped) return "Claude Desktop (stopped)";
    return "Claude Desktop";
  },
};

// Linux, any other terminal: its window comes forward, but not a tab inside it. Every terminal the
// plugin can't select tabs in is this app, on a desktop that can raise windows.
const linuxWindowOnlyApp = {
  name: "Terminal window",
  layer: "cli",
  firstEvent: "SessionStart",
  platforms: { linux: LINUX_WINDOW },
  describeSelection: (session) => `Raised the terminal window for ${session.owner.tty}.`,
  describePlace: (slot) => `${slot.tty} (window only)`,
};

// tmux: once the session's pane is selected, the terminal its tmux client runs in comes forward. The
// client is a process in that terminal's tab, so it's focused as if it were a session: its environment
// names its app the way a hook's does (identify.mjs), and that app's driver brings the tab forward.
// A terminal the plugin doesn't know leaves only the pane selected.
// A control-mode client (iTerm2's tmux integration, `tmux -CC`) runs in a gateway tab, while iTerm2
// shows the pane in a tab of its own and follows the window tmux selects, so the app is only activated.
const activateITerm2 = createMacAppActivation("com.googlecode.iterm2");

export function createTmuxClientFocus(platform) {
  return async ({ owner, environment, controlMode }, tools) => {
    // Linux raises any other terminal's window; the desktop's tool says when it can't.
    const { app, target } = detectTerminalApp(environment, { platform, windows: platform === "linux" });
    // A client inside another tmux would lead back here.
    if (app === "tmux") return;
    if (controlMode) {
      if (platform === "darwin" && app === "iterm2") await activateITerm2(null, tools.ownerLookup, tools.execute);
      return;
    }
    const actions = findSessionActions({ app }, platform);
    if (!actions) return;
    await actions.focus({ owner, app, target }, { ...tools, name: actions.name });
  };
}

const tmuxApp = {
  name: "tmux",
  layer: "cli",
  firstEvent: "SessionStart",
  platforms: {
    darwin: createTmuxDriver("darwin", createTmuxClientFocus("darwin")),
    linux: createTmuxDriver("linux", createTmuxClientFocus("linux")),
  },
  describeSelection: (session) => `Selected ${session.owner.tty} in tmux.`,
  describePlace: (slot) => slot.tty,
};

export const APPS = Object.freeze({
  terminal: createTerminalApp("Terminal", { darwin: APPLE_SCRIPT }),
  iterm2: createTerminalApp("iTerm2", { darwin: APPLE_SCRIPT }),
  ghostty: createTerminalApp("Ghostty", { darwin: APPLE_SCRIPT, linux: GHOSTTY_GTK }),
  kitty: createTerminalApp("kitty", { darwin: KITTY_MAC, linux: KITTY_LINUX }),
  wezterm: createTerminalApp("WezTerm", { darwin: WEZTERM_MAC, linux: WEZTERM_LINUX }),
  konsole: createTerminalApp("Konsole", { linux: KONSOLE_LINUX }),
  desktop: desktopApp,
  linuxWindowOnly: linuxWindowOnlyApp,
  tmux: tmuxApp,
});

// The app a session runs in, or null for a session that shows lights only. Session data comes from
// hooks and the helper, so only APPS' own keys count: "toString" or "constructor" must not match.
export function appOf(session) {
  const key = session?.app;
  if (typeof key !== "string" || !Object.hasOwn(APPS, key)) return null;
  return APPS[key];
}

// What an Agent Key and New Chat can do for a session on this platform: { name, focus, open }, or null
// when the session shows lights only here, because its app isn't known or isn't reached on this platform.
export function findSessionActions(session, platform = process.platform) {
  const app = appOf(session);
  if (!app || !Object.hasOwn(app.platforms, platform)) return null;
  return { name: app.name, ...app.platforms[platform] };
}
