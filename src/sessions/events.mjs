// The Claude Code hook events the plugin listens to (see hooks/hooks.json), and the state each one
// puts a session in. The state picks the Agent Key's light colour in device/device.mjs.
export const EVENT_STATES = new Map([
  ["SessionStart", "idle"],
  ["UserPromptSubmit", "working"],
  ["PermissionRequest", "waiting"],
  // Only for AskUserQuestion: the hook's matcher limits it, and hookEvent checks it again.
  ["PreToolUse", "waiting"],
  ["PostToolUse", "working"],
  ["PostToolUseFailure", "working"],
  ["Elicitation", "waiting"],
  ["ElicitationResult", "working"],
  ["Stop", "complete"],
  ["StopFailure", "error"],
  ["SessionEnd", "closed"],
]);

// Subagent events carry the parent's session_id plus an agent_id. They light the parent's key but never
// change its own state: a subagent that stops doesn't complete the session. They have their own map, so
// SubagentStart and SubagentStop can never be read as the parent's events. null ends the subagent.
export const AGENT_EVENT_STATES = new Map([
  ["SubagentStart", "working"],
  ["PostToolUse", "working"],
  ["PostToolUseFailure", "working"],
  ["ElicitationResult", "working"],
  ["PermissionRequest", "waiting"],
  // Not seen from subagents: hooks.json sends PreToolUse only for AskUserQuestion, which subagents can't
  // call. Kept so a subagent that could ask would show waiting, like the main thread.
  ["PreToolUse", "waiting"],
  ["Elicitation", "waiting"],
  ["SubagentStop", null],
  // Not seen from subagents either: they end their turn with SubagentStop. Kept so a subagent's Stop or
  // StopFailure, if Claude Code ever sends one, ends the subagent instead of being ignored.
  ["Stop", null],
  ["StopFailure", null],
]);
