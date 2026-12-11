// Konsole on Linux: its D-Bus API selects a session's tab and opens New Chat.
import { COMMAND_OPTIONS, START_COMMAND, createControlledTerminal } from "./controlled-terminal.mjs";
import { raiseSessionWindow } from "./linux-window.mjs";

// Where the session is in Konsole, from the variables Konsole sets in its shell, or null outside Konsole.
export function detectKonsole(env) {
  const session = /^\/Sessions\/([0-9]+)$/.exec(env.KONSOLE_DBUS_SESSION ?? "");
  if (!session) return null;
  if (!/^org\.kde\.konsole(-[0-9]+)?$/.test(env.KONSOLE_DBUS_SERVICE ?? "")) return null;
  if (!/^\/Windows\/[0-9]+$/.test(env.KONSOLE_DBUS_WINDOW ?? "")) return null;
  return { service: env.KONSOLE_DBUS_SERVICE, window: env.KONSOLE_DBUS_WINDOW, session: session[1] };
}

function call(target, execute, path, method, ...args) {
  return execute("dbus-send", ["--session", "--print-reply", `--dest=${target.service}`, path, method, ...args], COMMAND_OPTIONS);
}

const driver = {
  async focus(target, execute) {
    await call(target, execute, target.window, "org.kde.konsole.Window.setCurrentSession", `int32:${target.session}`);
  },
  async open(target, cwd, execute) {
    const { stdout } = await call(target, execute, target.window, "org.kde.konsole.Window.newSession", "string:", `string:${cwd}`);
    const session = /int32 ([0-9]+)/.exec(stdout)?.[1];
    if (!session) throw new Error("Konsole did not report the new tab.");
    try {
      await call(target, execute, `/Sessions/${session}`, "org.kde.konsole.Session.runCommand", `string:${START_COMMAND}`);
    } catch {
      // Konsole 25.12 and later refuse runCommand unless this setting is on.
      throw new Error("Konsole opened a tab in the project. Start claude there, or turn on \"Enable the security sensitive parts of the DBus API\" in Konsole's settings.");
    }
  },
};

export const KONSOLE_LINUX = createControlledTerminal(driver, raiseSessionWindow);
