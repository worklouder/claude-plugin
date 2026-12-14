// Answers the commands hooks and the CLI send through callHelper (shared/helper-connection.mjs).
//   event      a hook event for Sessions; the answer carries
//              a setup URL when first-run setup should open   from hook/hook.mjs
//   agent-event  a subagent's hook event for Sessions         from hook/hook.mjs
//   status     the helper's status                            from /worklouder:status
//   device     choose which device the plugin uses            from scripts/worklouder device <id>
//   add-layer  add the Claude-CLI layer                       from scripts/worklouder add-layer
//   setup-url  a setup page URL                               from /worklouder:setup and onboard
//   stop       shut the helper down                           from scripts/worklouder port
// ("ping" is answered by helper-connection.mjs itself.)
import { appOf } from "../sessions/apps.mjs";
import { chooseHelperCommand } from "../sessions/identify.mjs";

// First-run setup opens on a session's first event, and offers the layer for the session's app.
// A session that shows lights only runs in a terminal, so it gets the CLI layer.
const LIGHTS_ONLY = { layer: "cli", firstEvent: "SessionStart" };

function setupFor(event) {
  return appOf(event) ?? LIGHTS_ONLY;
}

export function createCommands({
  sessions, device, lights, layers, setupServer, status, onActivity, isStopped, stop,
}) {
  return async function handleCommand(command, data) {
    if (isStopped()) throw new Error("The Work Louder helper is shutting down.");
    onActivity();
    switch (command) {
      case "event": {
        // Each command takes only its own kind, so a subagent update never reaches the parent path.
        if (chooseHelperCommand(data) !== "event") return { setupUrl: null };
        if (sessions.receive(data)) lights.refresh();
        const { layer, firstEvent } = setupFor(data);
        if (data?.event !== firstEvent) return { setupUrl: null };
        // null once first-run setup has been shown for that layer type.
        const { url } = setupServer.createUrl({ automatic: true, kind: layer });
        return { setupUrl: url };
      }
      case "agent-event":
        if (chooseHelperCommand(data) !== "agent-event") return {};
        if (sessions.receive(data)) lights.refresh();
        return {};
      case "status":
        return status();
      case "device":
        await device.choose(data?.id);
        return status();
      case "add-layer":
        // The add-layer command runs in a terminal, so it installs the CLI layer.
        return device.addLayer(data, layers.cli, "cli");
      case "setup-url":
        return setupServer.createUrl({ automatic: data?.automatic, kind: data?.kind });
      case "stop":
        // Answer first, then close, so the caller gets the reply before the port is freed.
        setImmediate(() => void stop());
        return {};
      default:
        throw new Error("Unknown Work Louder command.");
    }
  };
}
