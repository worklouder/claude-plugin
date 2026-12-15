// The helper's list of Claude Code sessions. Each hook event updates one session; the first six
// sessions are the six Agent Keys. This file holds the rules only: it runs no commands and reads
// no files itself, except through the functions passed to prune and releaseArchived.
import { basename } from "node:path";
import { desktopSessionState } from "./desktop-sessions.mjs";
import { AGENT_EVENT_STATES, EVENT_STATES } from "./events.mjs";
import { AGENT_ID, isDesktopId, isRunning, sameOwner, SESSION_ID, TTY } from "./identify.mjs";

const AGENT_KEYS = 6;
const MAX_SESSIONS = 64;
// Remembers recently ended sessions, so a late event can't bring one back.
const MAX_ENDED = 64;
// Archiving writes isArchived about a second after SessionEnd reaches the hook, so the check waits.
const ARCHIVE_DELAY = 2000;
const MAX_AGENTS = 64;
// A subagent interrupted with Esc may never send SubagentStop. Its time only moves on when a tool
// finishes, and Bash's longest timeout is 10 minutes, so the limit sits above that plus model time.
// It stays short because an interrupted subagent holds the key blue for all of it.
export const AGENT_STALE_MS = 15 * 60 * 1000;

function isAgentUpdate(update) {
  return update?.agent !== undefined;
}

function isTrackedEvent(update) {
  if (!isAgentUpdate(update)) return EVENT_STATES.has(update?.event);
  if (typeof update.agent !== "string" || !AGENT_ID.test(update.agent)) return false;
  return AGENT_EVENT_STATES.has(update.event);
}

function isValidUpdate(update) {
  if (!isTrackedEvent(update)) return false;
  if (typeof update.id !== "string" || !SESSION_ID.test(update.id)) return false;
  if (!Number.isSafeInteger(update.owner?.pid) || update.owner.pid < 2) return false;
  return Number.isFinite(update.at);
}

// A Claude Desktop session outlives its process: Claude Desktop stops the process on quit, update or
// memory pressure while the session stays in its sidebar. A terminal session ends with its process.
function isDesktopSession(session) {
  return session.app === "desktop";
}

// Whether an event may come from a different process than the one that owns the session so far.
function mayChangeProcess(update, current) {
  // A restarted session announces its new process with SessionStart.
  if (update.event === "SessionStart") return true;
  if (!isDesktopSession(update)) return false;
  // Claude Desktop gives a session a new process each time it resumes it, and a prompt
  // may arrive before the helper has seen that SessionStart.
  if (current.stoppedAt) return true;
  return update.event === "UserPromptSubmit";
}

// A stopped desktop session's subagents stopped with its process.
function stopDesktopSession(session, fields) {
  return { ...session, ...fields, ...noAgents() };
}

// The state a session's key shows. The session's own waiting or error comes first, as it needs the
// user. Then a subagent waiting on a prompt, then any running subagent, then the session's own state.
// It's worked out when read, never stored, so it can't fall behind a change.
function shownState(session) {
  if (session.ownState === "waiting" || session.ownState === "error") return session.ownState;
  const agentStates = [...session.agents.values()].map(({ state }) => state);
  if (agentStates.includes("waiting")) return "waiting";
  if (agentStates.length) return "working";
  return session.ownState;
}

// Session fields for a new process, or a session first seen through one of its subagents.
function noAgents() {
  return { agents: new Map(), stoppedAgents: new Map() };
}

// Each change to a session makes a new session object with its own maps, so no two objects share one.

// A prompt the user typed, not one Claude Code sent when a subagent reported back (identify.mjs).
function isTypedPrompt(update) {
  return update.event === "UserPromptSubmit" && update.notification !== true;
}

// Subagents run in the session's process, so they keep only while that process does.
function agentsToKeep(update, current) {
  if (!current || !sameOwner(current.owner, update.owner)) return noAgents();
  const agents = new Map(current.agents);
  // An approved permission stays "waiting" until the tool's PostToolUse, so the agent may be running a
  // long approved tool. A new prompt demotes it to working: if it was interrupted instead, it then expires.
  // It keeps its own time. The prompt's time would refuse the agent's own SubagentStop when that reaches
  // the helper after the prompt, and would give a stopped agent a fresh AGENT_STALE_MS. Another
  // subagent reporting back says nothing about this one's prompt, so only a typed prompt demotes.
  if (isTypedPrompt(update)) {
    for (const [agent, { state, at }] of agents) {
      if (state === "waiting") agents.set(agent, { state: "working", at });
    }
  }
  return { agents, stoppedAgents: new Map(current.stoppedAgents) };
}

// The session after one of its subagents' events, or null when the event is refused.
function withAgentEvent(session, update) {
  const previous = session.agents.get(update.agent);
  // Events can arrive out of order; an older one never overwrites a newer one or revives a stopped agent.
  if (previous && previous.at > update.at) return null;
  if ((session.stoppedAgents.get(update.agent) ?? -Infinity) >= update.at) return null;
  const state = AGENT_EVENT_STATES.get(update.event);
  if (state) return withLiveAgent(session, update.agent, { state, at: update.at });
  return withStoppedAgent(session, update.agent, update.at);
}

function withLiveAgent(session, agent, entry) {
  if (!session.agents.has(agent) && session.agents.size >= MAX_AGENTS) return null;
  return { ...session, agents: new Map(session.agents).set(agent, entry) };
}

function withStoppedAgent(session, agent, at) {
  const agents = new Map(session.agents);
  agents.delete(agent);
  const stoppedAgents = new Map(session.stoppedAgents).set(agent, at);
  if (stoppedAgents.size > MAX_AGENTS) stoppedAgents.delete(stoppedAgents.keys().next().value);
  return { ...session, agents, stoppedAgents };
}

// The session without working subagents that have sent nothing for AGENT_STALE_MS, or the same session
// when none has. Waiting ones are never expired by silence: a permission prompt can sit unanswered for
// hours and the amber key is the only signal, as for the session's own waiting state. A new prompt
// demotes them to working (agentsToKeep).
function withoutSilentAgents(session, now) {
  const agents = new Map(session.agents);
  for (const [agent, { state, at }] of agents) {
    if (state === "working" && now - at > AGENT_STALE_MS) agents.delete(agent);
  }
  if (agents.size === session.agents.size) return session;
  return { ...session, agents };
}

export class Sessions {
  // Session id → { id, event, at, owner, cwd, app, desktopId?, ownState, agents, stoppedAgents,
  // stoppedAt? }, in arrival order. ownState is the state the session's own events set; slots() adds the
  // state its key shows. agents: subagent id → { state, at } for each live subagent. stoppedAgents:
  // subagent id → when it stopped, so a late event can't bring it back.
  items = new Map();
  // Session id → when it ended.
  ended = new Map();
  // The session the Agent Keys or the last prompt selected; its key pulses.
  selectedId = null;

  // Applies one hook event. Returns true when anything the keys show changed.
  receive(update) {
    if (!isValidUpdate(update)) return false;
    if (isAgentUpdate(update)) return this.receiveAgent(update);
    const current = this.items.get(update.id);
    // Events can arrive out of order; an older one never overwrites a newer one.
    if (current && current.at > update.at) return false;
    const desktop = isDesktopSession(update);
    if (desktop) {
      if (!isDesktopId(update.desktopId)) return false;
      if (current && current.desktopId !== update.desktopId) return false;
    }
    if (update.event === "SessionEnd") return this.end(update, current);

    // Terminal sessions are found by their TTY. Desktop sessions have none.
    if (!desktop && !TTY.test(update.owner.tty)) return false;
    if (typeof update.owner.started !== "string") return false;
    // Claude Desktop starts spare sessions before anyone uses them, so a desktop session takes a key on its first prompt.
    if (desktop && !current && update.event !== "UserPromptSubmit") return false;
    if (!this.mayRestart(update)) return false;
    if (current && !sameOwner(current.owner, update.owner)) {
      if (!mayChangeProcess(update, current)) return false;
    }
    if (!this.replaceSessionsOfSameProcess(update)) return false;
    if (desktop && !current) this.dropEarlierConversations(update);
    if (!current && this.items.size >= MAX_SESSIONS) return false;

    let ownState = EVENT_STATES.get(update.event);
    // Resuming a desktop session keeps the state it showed before the app stopped it.
    if (desktop && current && update.event === "SessionStart") ownState = current.ownState;
    this.items.set(update.id, { ...update, ownState, ...agentsToKeep(update, current) });
    // A subagent reporting back isn't the user turning to this session.
    if (isTypedPrompt(update)) this.selectedId = update.id;
    return true;
  }

  // Applies a subagent's event to its parent session. It never takes a key from another session,
  // changes the selection, or brings back an ended or stopped session.
  receiveAgent(update) {
    if (this.ended.has(update.id)) return false;
    const current = this.items.get(update.id);
    if (!current) return this.addFromAgent(update);
    if (current.stoppedAt || !sameOwner(current.owner, update.owner)) return false;
    const next = withAgentEvent(current, update);
    if (!next) return false;
    this.items.set(update.id, next);
    return shownState(next) !== shownState(current);
  }

  // The helper can start after the session did; its subagent then makes the session known.
  addFromAgent(update) {
    // A desktop session takes a key on its first prompt, never earlier.
    if (isDesktopSession(update)) return false;
    if (!TTY.test(update.owner.tty) || typeof update.owner.started !== "string") return false;
    for (const session of this.items.values()) {
      if (sameOwner(session.owner, update.owner)) return false;
    }
    if (this.items.size >= MAX_SESSIONS) return false;
    // A stop says nothing about the session's activity, and an internal agent sends one after most turns.
    if (!AGENT_EVENT_STATES.get(update.event)) return false;
    const { agent, ...parent } = update;
    // A subagent may run in a worktree, so its cwd isn't the parent's. The parent's next own event brings
    // its cwd and real state, and at 0 lets any of its events through.
    const session = withAgentEvent({ ...parent, cwd: null, at: 0, ownState: "idle", ...noAgents() }, update);
    if (!session) return false;
    this.items.set(update.id, session);
    return true;
  }

  end(update, current) {
    // Only the process that owns the session can end it.
    if (current?.owner.pid !== update.owner.pid) return false;
    if (update.owner.started && !sameOwner(current.owner, update.owner)) return false;
    // Claude Desktop stops a session's process on quit, update or memory pressure while the session stays
    // in its sidebar, so the Agent Key stays until releaseArchived finds the session archived or deleted.
    if (isDesktopSession(current)) {
      this.items.set(update.id, stopDesktopSession(current, { at: update.at, stoppedAt: update.at }));
      return true;
    }
    this.ended.set(update.id, update.at);
    if (this.ended.size > MAX_ENDED) this.ended.delete(this.ended.keys().next().value);
    return this.remove(update.id);
  }

  // An ended session only comes back with a SessionStart that happened after it ended, as when it's resumed.
  mayRestart(update) {
    if (!this.ended.has(update.id)) return true;
    if (update.event !== "SessionStart") return false;
    if (this.ended.get(update.id) > update.at) return false;
    this.ended.delete(update.id);
    return true;
  }

  // One process runs one session at a time: /clear and /resume start a new session id in the same process.
  // A newer SessionStart replaces the old session; any other event from the same process is refused.
  replaceSessionsOfSameProcess(update) {
    for (const session of this.items.values()) {
      if (session.id === update.id || !sameOwner(session.owner, update.owner)) continue;
      if (update.event !== "SessionStart" || session.at > update.at) return false;
      this.remove(session.id);
    }
    return true;
  }

  // A Claude Desktop session in the sidebar can hold several conversations over time: /clear starts
  // a new conversation, with a new session id, in a new process. Its key follows the latest one.
  dropEarlierConversations(update) {
    for (const session of this.items.values()) {
      if (session.id !== update.id && session.desktopId === update.desktopId) this.remove(session.id);
    }
  }

  remove(id) {
    if (this.selectedId === id) this.selectedId = null;
    return this.items.delete(id);
  }

  // Drops terminal sessions whose process has exited without SessionEnd, for example after a crash, and
  // subagents that have gone silent. Returns true when anything the keys show changed.
  prune(now = Date.now(), running = isRunning) {
    let changed = false;
    for (const session of this.items.values()) {
      // Checked once: a process that exits between two checks would look like a stopped desktop session.
      const isAlive = running(session.owner.pid);
      if (!isAlive && !isDesktopSession(session)) {
        if (this.remove(session.id)) changed = true;
        continue;
      }
      const next = this.pruneSession(session, now, isAlive);
      if (next === session) continue;
      this.items.set(session.id, next);
      if (shownState(next) !== shownState(session)) changed = true;
    }
    return changed;
  }

  // The session after pruning, or the same session when nothing changed.
  pruneSession(session, now, isAlive) {
    if (isAlive) return withoutSilentAgents(session, now);
    // A desktop session whose process ended without SessionEnd is stopped, not gone.
    if (session.stoppedAt) return session;
    return stopDesktopSession(session, { stoppedAt: now });
  }

  // Frees the keys of stopped desktop sessions that Claude Desktop has archived or deleted.
  async releaseArchived(readState = desktopSessionState, now = Date.now()) {
    const stopped = [...this.items.values()].filter((session) => isDesktopSession(session) && session.stoppedAt);
    let changed = false;
    for (const session of stopped) {
      if (now - session.stoppedAt < ARCHIVE_DELAY) continue;
      const state = await readState(session.desktopId);
      if (state !== "archived" && state !== "missing") continue;
      // The app may have resumed the session while its file was being read.
      if (this.items.get(session.id)?.stoppedAt !== session.stoppedAt) continue;
      if (this.remove(session.id)) changed = true;
    }
    return changed;
  }

  // The six Agent Keys: the six oldest sessions, each with the state its key shows, or null for an empty key.
  slots() {
    const active = [...this.items.values()].slice(0, AGENT_KEYS);
    return Array.from({ length: AGENT_KEYS }, (_, index) => {
      const session = active[index];
      if (!session) return null;
      return { ...session, state: shownState(session) };
    });
  }

  // What /worklouder:status and the setup page show for each key.
  status() {
    return this.slots().map((session) => session && ({
      name: `${basename(session.cwd || "/Session")} · ${session.id.slice(0, 8)}`,
      state: session.state,
      tty: session.owner.tty,
      app: session.app,
      stopped: Boolean(session.stoppedAt),
    }));
  }
}
