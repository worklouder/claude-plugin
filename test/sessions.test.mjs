import assert from "node:assert/strict";
import { test } from "node:test";
import { AGENT_STALE_MS, focusSession, helperCommand, hookEvent, newSession, Sessions } from "../src/sessions.mjs";

const owner = { pid: 100, tty: "ttys007", started: "Tue Nov 10 12:00:00 2026" };
const env = { TERM_PROGRAM: "Apple_Terminal" };
const event = (name, id = "session-1", processOwner = owner, at = 100) => hookEvent(
  { session_id: id, hook_event_name: name, cwd: "/private/tmp/project", prompt: "secret", tool_input: { content: "private" } },
  processOwner, env, at,
);

test("Claude hooks preserve session identity and strip prompt and tool data", () => {
  const submitted = event("UserPromptSubmit");
  assert.deepEqual(Object.keys(submitted), ["id", "event", "at", "owner", "cwd", "terminal"]);
  assert.equal(submitted.terminal, "terminal");
  const raw = { session_id: "session-1", hook_event_name: "SessionStart" };
  assert.equal(hookEvent(raw, owner, { ...env, TMUX: "active" }).terminal, null);
  assert.equal(hookEvent(raw, owner, { ...env, CLAUDE_CODE_REMOTE: "true" }), null);
  assert.equal(hookEvent({ ...raw, agent_id: "subagent" }, owner, env), null);
  assert.equal(hookEvent({ ...raw, hook_event_name: "SubagentStart" }, owner, env), null);
  assert.equal(hookEvent({ ...raw, hook_event_name: "PostToolUse", agent_id: "../x" }, owner, env), null);
  assert.equal(hookEvent({ ...raw, hook_event_name: "PostToolUse", agent_id: "a1" }, owner, env).agent, "a1");
  assert.equal(hookEvent(raw, owner, { ...env, CLAUDE_JOB_DIR: "/private/tmp/jobs/session-1" }), null);
});

const agentEvent = (name, agent, at, id = "session-1", processOwner = owner) => hookEvent(
  { session_id: id, hook_event_name: name, agent_id: agent, tool_name: "AskUserQuestion" }, processOwner, env, at,
);
const state = (sessions) => sessions.slots()[0]?.state;

test("a running subagent keeps the session working after the parent stops", () => {
  const sessions = new Sessions();
  sessions.receive(event("UserPromptSubmit", "session-1", owner, 100));
  assert.equal(sessions.receive(agentEvent("SubagentStart", "a1", 110)), false);
  sessions.receive(event("Stop", "session-1", owner, 120));
  assert.equal(state(sessions), "working");
  assert.equal(sessions.receive(agentEvent("PostToolUse", "a1", 130)), false);
  assert.equal(sessions.receive(agentEvent("SubagentStop", "a1", 140)), true);
  assert.equal(state(sessions), "complete");
  assert.equal(sessions.receive(agentEvent("PostToolUse", "a1", 135)), false);
  assert.equal(state(sessions), "complete");
});

test("subagent events light the parent key and leave its slot and selection alone", () => {
  const sessions = new Sessions();
  sessions.receive(event("SessionStart", "session-1", owner, 100));
  sessions.receive(event("Stop", "session-1", owner, 110));
  assert.equal(sessions.receive(agentEvent("PostToolUse", "a1", 120)), true);
  assert.equal(state(sessions), "working");
  assert.equal(sessions.selectedId, null);
  assert.equal(sessions.items.size, 1);
  sessions.receive(agentEvent("SubagentStart", "a2", 125));
  sessions.receive(agentEvent("SubagentStop", "a1", 130));
  assert.equal(state(sessions), "working");
  sessions.receive(agentEvent("SubagentStop", "a2", 140));
  assert.equal(state(sessions), "complete");
});

test("a subagent permission prompt shows waiting until it is answered", () => {
  const sessions = new Sessions();
  sessions.receive(event("UserPromptSubmit", "session-1", owner, 100));
  sessions.receive(agentEvent("SubagentStart", "a1", 110));
  sessions.receive(agentEvent("SubagentStart", "a2", 111));
  sessions.receive(agentEvent("PermissionRequest", "a1", 120));
  sessions.receive(event("PostToolUse", "session-1", owner, 125));
  assert.equal(state(sessions), "waiting");
  sessions.receive(agentEvent("PostToolUse", "a1", 130));
  assert.equal(state(sessions), "working");
  sessions.receive(agentEvent("PermissionRequest", "a2", 140));
  sessions.receive(event("UserPromptSubmit", "session-1", owner, 150));
  assert.deepEqual(sessions.slots()[0].agents.get("a2"), { state: "working", at: 150 });
  assert.equal(state(sessions), "working");
});

test("waiting subagents are never expired by silence; a new prompt demotes them and then they can expire", () => {
  const sessions = new Sessions();
  const live = { ...owner, pid: process.pid };
  sessions.receive(event("UserPromptSubmit", "session-1", live, 100));
  sessions.receive(agentEvent("PermissionRequest", "a1", 110, "session-1", live));
  assert.equal(sessions.prune(110 + 100 * AGENT_STALE_MS), false);
  assert.equal(state(sessions), "waiting");
  sessions.receive(event("UserPromptSubmit", "session-1", live, 500));
  sessions.receive(event("Stop", "session-1", live, 510));
  assert.equal(state(sessions), "working");
  assert.equal(sessions.prune(500 + AGENT_STALE_MS), false);
  assert.equal(sessions.prune(501 + AGENT_STALE_MS), true);
  assert.equal(state(sessions), "complete");
});

test("the parent own waiting and error states outrank working subagents", () => {
  const sessions = new Sessions();
  sessions.receive(event("UserPromptSubmit", "session-1", owner, 100));
  sessions.receive(agentEvent("SubagentStart", "a1", 110));
  sessions.receive(event("PermissionRequest", "session-1", owner, 120));
  assert.equal(state(sessions), "waiting");
  sessions.receive(event("StopFailure", "session-1", owner, 130));
  assert.equal(state(sessions), "error");
});

test("silent subagents expire, and a subagent cannot claim another session or a closed one", () => {
  const sessions = new Sessions();
  const live = { ...owner, pid: process.pid };
  sessions.receive(event("UserPromptSubmit", "session-1", live, 100));
  sessions.receive(agentEvent("SubagentStart", "a1", 110, "session-1", live));
  sessions.receive(event("Stop", "session-1", live, 120));
  assert.equal(AGENT_STALE_MS, 15 * 60 * 1000);
  assert.equal(sessions.prune(110 + AGENT_STALE_MS), false);
  assert.equal(sessions.prune(111 + AGENT_STALE_MS), true);
  assert.equal(state(sessions), "complete");
  assert.equal(sessions.receive(agentEvent("PostToolUse", "a9", 200, "session-2", live)), false);
  sessions.receive(event("SessionEnd", "session-1", { pid: live.pid }, 300));
  assert.equal(sessions.receive(agentEvent("PostToolUse", "a1", 400, "session-1", live)), false);
  assert.equal(sessions.items.size, 0);
});

test("a session first seen through a subagent event keeps no subagent directory", () => {
  const sessions = new Sessions();
  const raw = { session_id: "session-1", hook_event_name: "PostToolUse", agent_id: "a1", cwd: "/private/tmp/worktree" };
  const update = hookEvent(raw, owner, env, 100);
  assert.equal(update.cwd, "/private/tmp/worktree");
  assert.equal(sessions.receive(update), true);
  const session = sessions.items.get("session-1");
  assert.equal(session.cwd, null);
  assert.equal(session.own, "idle");
  assert.equal(session.terminal, "terminal");
  sessions.receive(event("Stop", "session-1", owner, 110));
  assert.equal(sessions.items.get("session-1").cwd, "/private/tmp/project");
});

test("subagent updates use their own helper command so an old helper rejects them", () => {
  assert.equal(helperCommand(event("UserPromptSubmit")), "event");
  assert.equal(helperCommand(event("SessionEnd")), "event");
  assert.equal(helperCommand(agentEvent("PostToolUse", "a1", 100)), "agent-event");
  assert.equal(helperCommand(agentEvent("SubagentStop", "a1", 100)), "agent-event");
});

test("receive() validates subagent input itself", () => {
  const sessions = new Sessions();
  const update = (fields) => ({ id: "session-1", at: 100, owner, cwd: null, terminal: null, ...fields });
  assert.equal(sessions.receive(update({ event: "SessionEnd", agent: "a1" })), false);
  assert.equal(sessions.receive(update({ event: "SessionStart", agent: "a1" })), false);
  assert.equal(sessions.receive(update({ event: "PostToolUse", agent: null })), false);
  assert.equal(sessions.receive(update({ event: "PostToolUse", agent: "" })), false);
  assert.equal(sessions.receive(update({ event: "PostToolUse", agent: "../x" })), false);
  assert.equal(sessions.receive(update({ event: "PostToolUse", agent: 7 })), false);
  assert.equal(sessions.receive(update({ event: "SubagentStop" })), false);
  assert.equal(sessions.receive(update({ event: "SubagentStart" })), false);
  assert.equal(sessions.items.size, 0);
  assert.equal(sessions.receive(update({ event: "PostToolUse", agent: "a1" })), true);
  assert.equal(sessions.receive(update({ event: "SubagentStop", at: 200 })), false);
  assert.equal(state(sessions), "working");
});

test("an empty or null agent_id is the main thread", () => {
  const raw = { session_id: "session-1", hook_event_name: "Stop", cwd: "/private/tmp/project" };
  const parent = hookEvent(raw, owner, env, 100);
  for (const agent_id of [null, ""]) {
    const update = hookEvent({ ...raw, agent_id }, owner, env, 100);
    assert.deepEqual(update, parent);
    assert.deepEqual(Object.keys(update), ["id", "event", "at", "owner", "cwd", "terminal"]);
  }
  assert.equal(hookEvent({ ...raw, hook_event_name: "SubagentStop", agent_id: "" }, owner, env), null);
  assert.equal(hookEvent({ ...raw, agent_id: 0 }, owner, env), null);
});

test("Agent Key slots remain stable across state changes and release on session end", () => {
  const sessions = new Sessions();
  const other = { ...owner, pid: 101, tty: "ttys008" };
  sessions.receive(event("SessionStart"));
  sessions.receive(event("SessionStart", "session-2", other));
  sessions.receive(event("UserPromptSubmit", "session-2", other, 200));
  sessions.receive(event("PermissionRequest", "session-2", other, 300));
  assert.deepEqual(sessions.slots().slice(0, 2).map(({ state }) => state), ["idle", "waiting"]);
  assert.equal(sessions.receive(event("Stop", "session-2", other, 250)), false);
  sessions.receive(event("StopFailure", "session-2", other, 400));
  assert.equal(sessions.slots()[1].state, "error");
  assert.equal(sessions.receive(event("SessionEnd", "session-2", owner, 450)), false);
  assert.equal(sessions.receive(event("SessionEnd", "session-2", { pid: other.pid }, 500)), true);
  assert.equal(sessions.slots()[1], null);
  assert.equal(sessions.receive(event("PostToolUse", "session-2", other, 501)), false);
  assert.equal(sessions.receive(event("SessionStart", "session-2", other, 600)), true);
});

test("navigation passes the exact verified TTY to AppleScript and refuses a reused PID", async () => {
  const update = event("SessionStart");
  let execution;
  await focusSession(update, async () => owner, async (...args) => { execution = args; });
  assert.equal(execution[0], "/usr/bin/osascript");
  assert.equal(execution[1].at(-1), "/dev/ttys007");
  execution = null;
  await assert.rejects(focusSession(update, async () => ({ ...owner, started: "later" }), () => { execution = true; }), /closed/);
  assert.equal(execution, null);
});

test("sessions record which supported terminal they run in", () => {
  const raw = { session_id: "session-1", hook_event_name: "SessionStart" };
  const terminal = (environment) => hookEvent(raw, owner, environment).terminal;
  assert.equal(terminal({ TERM_PROGRAM: "iTerm.app" }), "iterm2");
  assert.equal(terminal({ TERM_PROGRAM: "ghostty" }), "ghostty");
  assert.equal(terminal({ TERM_PROGRAM: "ghostty", STY: "screen" }), null);
  assert.equal(terminal({ TERM_PROGRAM: "vscode" }), null);
  assert.equal(terminal({}), null);
});

test("navigation and new sessions run the script for the session's terminal", async () => {
  const calls = [];
  const execute = async (...args) => { calls.push(args); };
  for (const terminal of ["terminal", "iterm2", "ghostty"]) {
    const session = { owner, terminal, cwd: "/private/tmp/project" };
    await focusSession(session, async () => owner, execute);
    await newSession(session, async () => owner, execute);
  }
  const scripts = calls.map(([, args]) => args[1]);
  assert.equal(new Set(scripts).size, 6);
  assert.match(scripts[2], /application id "com\.googlecode\.iterm2"/);
  assert.match(scripts[3], /application id "com\.googlecode\.iterm2"/);
  assert.match(scripts[3], /create tab with default profile/);
  assert.match(scripts[4], /application "Ghostty"/);
  assert.match(scripts[5], /new tab in targetWindow/);
  assert.deepEqual(calls[3][1].slice(2), ["/dev/ttys007", "/private/tmp/project"]);
  await assert.rejects(focusSession({ owner, terminal: null }, async () => owner, execute), /outside Terminal, iTerm2 and Ghostty/);
  await assert.rejects(newSession({ owner, terminal: null, cwd: "/" }, async () => owner, execute), /Select an active/);
  assert.equal(calls.length, 6);
});

test("terminal script failures name the app that needs attention", async () => {
  const fail = (stderr) => async () => { throw Object.assign(new Error("osascript failed"), { stderr }); };
  const session = (terminal) => ({ owner, terminal, cwd: "/private/tmp/project" });
  await assert.rejects(focusSession(session("iterm2"), async () => owner, fail("execution error: (-1743)")),
    /control iTerm2 in macOS Privacy/);
  await assert.rejects(focusSession(session("ghostty"), async () => owner, fail("syntax error (-2741)")), /Update Ghostty/);
  await assert.rejects(newSession(session("ghostty"), async () => owner, fail("boom")),
    (error) => error.message === "Could not open a new Claude Code session in Ghostty." && error.cause.stderr === "boom");
});
