// kitty, on macOS and Linux: its remote control selects a session's window (kitty's name for a tab's
// split) and opens New Chat. It needs allow_remote_control and listen_on in kitty.conf; kitty then
// puts the socket in KITTY_LISTEN_ON for every shell it starts.
// https://sw.kovidgoyal.net/kitty/remote-control/
import {
  COMMAND_OPTIONS, START_COMMAND, activateMacApp, createControlledTerminal, createMacAppActivation,
} from "./controlled-terminal.mjs";
import { raiseSessionWindow } from "./linux-window.mjs";

const MAC_BUNDLE = "net.kovidgoyal.kitty";
// The helper may start outside a shell, without Homebrew on its PATH, so macOS uses the app's own copy.
const MAC_COMMAND = "/Applications/kitty.app/Contents/MacOS/kitty";

// Where the session is in kitty, from the variables kitty sets in its shell, or null outside kitty.
export function detectKitty(env) {
  if (!/^[0-9]+$/.test(env.KITTY_WINDOW_ID ?? "")) return null;
  return { window: env.KITTY_WINDOW_ID, socket: env.KITTY_LISTEN_ON || null };
}

// command is the kitty program to run.
function createKittyDriver(command) {
  function remote(target, execute, args) {
    if (!target.socket) {
      throw new Error("Set allow_remote_control and listen_on in kitty.conf, then restart kitty, to use Agent Keys with it.");
    }
    return execute(command, ["@", "--to", target.socket, ...args], COMMAND_OPTIONS);
  }
  return {
    async focus(target, execute) {
      await remote(target, execute, ["focus-window", "--match", `id:${target.window}`]);
    },
    async open(target, cwd, execute) {
      // The match puts the tab in the session's own OS window. send-text reads Python escapes, so \r is sent as typed.
      const { stdout } = await remote(target, execute,
        ["launch", "--type=tab", "--match", `window_id:${target.window}`, `--cwd=${cwd}`]);
      await remote(target, execute, ["send-text", "--match", `id:${stdout.trim()}`, `${START_COMMAND}\\r`]);
    },
    async launch(target, argv, execute) {
      await remote(target, execute, ["launch", "--type=os-window", ...argv]);
    },
  };
}

// On macOS focus-window makes the session's window kitty's key window, and activating kitty brings it forward.
export const KITTY_MAC = createControlledTerminal(createKittyDriver(MAC_COMMAND), createMacAppActivation(MAC_BUNDLE),
  (execute) => activateMacApp(MAC_BUNDLE, execute));
export const KITTY_LINUX = createControlledTerminal(createKittyDriver("kitty"), raiseSessionWindow);
