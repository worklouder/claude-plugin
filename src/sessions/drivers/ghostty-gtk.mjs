// Ghostty on Linux, which is built on GTK. Each surface (tab or split) exports its ID to the shell, and
// Ghostty's GTK actions take that ID over D-Bus: present-surface selects the tab, focuses the split and
// presents the window. On macOS Ghostty is reached through AppleScript instead (applescript.mjs).
import { COMMAND_OPTIONS, START_COMMAND, createControlledTerminal } from "./controlled-terminal.mjs";
import { raiseSessionWindow } from "./linux-window.mjs";

// Where the session is in Ghostty, from the variable Ghostty sets in its shell, or null outside Ghostty.
export function detectGhosttyGtk(env) {
  if (!/^0x(?!0+$)[0-9a-f]{16}$/i.test(env.GHOSTTY_SURFACE_ID ?? "")) return null;
  return { surface: BigInt(env.GHOSTTY_SURFACE_ID).toString() };
}

// GVariant text form of a string, for gdbus.
function gvariantString(value) {
  return `'${value.replace(/[\\']/g, (character) => `\\${character}`)}'`;
}

// Ghostty's default application ID. A custom `class` in its config changes it, and then this fails.
function action(execute, name, parameter) {
  return execute("gdbus", ["call", "--session", "--dest", "com.mitchellh.ghostty", "--object-path", "/com/mitchellh/ghostty",
    "--method", "org.gtk.Actions.Activate", name, `[<${parameter}>]`, "{}"], COMMAND_OPTIONS);
}

const driver = {
  async focus(target, execute) {
    await action(execute, "present-surface", `uint64 ${target.surface}`);
  },
  async open(target, cwd, execute) {
    // Ghostty can't type into a new tab, so the tab runs claude through a login shell and keeps that
    // shell when claude exits, which matches what the other terminals leave behind. Ghostty 1.4.0
    // ignores --working-directory here, so the shell also changes to the project itself.
    const shell = process.env.SHELL || "/bin/sh";
    const argv = [`--working-directory=${cwd}`, "-e", shell, "-lic", `cd -- "$1" && ${START_COMMAND}; exec "$0" -l`, shell, cwd];
    await action(execute, "new-tab", `(uint64 ${target.surface}, [${argv.map(gvariantString).join(", ")}])`);
  },
};

export const GHOSTTY_GTK = createControlledTerminal(driver, raiseSessionWindow);
