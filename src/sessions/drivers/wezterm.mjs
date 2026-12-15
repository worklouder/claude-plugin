// WezTerm, on macOS and Linux: wezterm cli, which comes with WezTerm, selects a session's pane and
// opens New Chat. https://wezterm.org/cli/cli/index.html
import {
  COMMAND_OPTIONS, START_COMMAND, activateMacApp, createControlledTerminal, createMacAppActivation,
} from "./controlled-terminal.mjs";
import { raiseSessionWindow } from "./linux-window.mjs";

const MAC_BUNDLE = "com.github.wez.wezterm";
// The helper may start outside a shell, without WezTerm on its PATH, so macOS uses the app's own copy.
const MAC_COMMAND = "/Applications/WezTerm.app/Contents/MacOS/wezterm";

// Where the session is in WezTerm, from the variables WezTerm sets in its shell, or null outside WezTerm.
export function detectWezterm(env) {
  if (!/^[0-9]+$/.test(env.WEZTERM_PANE ?? "")) return null;
  return { pane: env.WEZTERM_PANE, socket: env.WEZTERM_UNIX_SOCKET || null };
}

// command is the wezterm program to run.
function createWeztermDriver(command) {
  function cli(target, execute, args) {
    const env = { ...process.env };
    // The helper outlives the session it started in, so it must name the session's own WezTerm.
    if (target.socket) env.WEZTERM_UNIX_SOCKET = target.socket;
    else delete env.WEZTERM_UNIX_SOCKET;
    return execute(command, ["cli", ...args], { ...COMMAND_OPTIONS, env });
  }
  return {
    async focus(target, execute) {
      // Since WezTerm 20230326 this also switches to the pane's tab.
      await cli(target, execute, ["activate-pane", "--pane-id", target.pane]);
    },
    async open(target, cwd, execute) {
      const { stdout } = await cli(target, execute, ["spawn", "--pane-id", target.pane, "--cwd", cwd]);
      await cli(target, execute, ["send-text", "--pane-id", stdout.trim(), "--no-paste", `${START_COMMAND}\r`]);
    },
    async launch(target, argv, execute) {
      await cli(target, execute, ["spawn", "--new-window", "--", ...argv]);
    },
  };
}

export const WEZTERM_MAC = createControlledTerminal(createWeztermDriver(MAC_COMMAND), createMacAppActivation(MAC_BUNDLE),
  (execute) => activateMacApp(MAC_BUNDLE, execute));
export const WEZTERM_LINUX = createControlledTerminal(createWeztermDriver("wezterm"), raiseSessionWindow);
