import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

const cwd = dirname(fileURLToPath(import.meta.url));
const extensionPath = join(cwd, "response-stats.ts");
// Keep the developer's personal response-stats.json out of the test run.
process.env.PI_CODING_AGENT_DIR = join(cwd, ".test-agent");
const piEntryPath = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
const piDist = dirname(piEntryPath);
const { clearExtensionCache, createExtensionRuntime, loadExtensionsCached } = await import(
  pathToFileURL(join(piDist, "core", "extensions", "loader.js")).href
);
const { createEventBus } = await import(pathToFileURL(join(piDist, "core", "event-bus.js")).href);

const STATE_TYPE = "response-stats-state";

function stateEntry({
  version = 1,
  totalOutputTokens,
  totalDurationMs,
  lastRunTokens,
  lastTps,
  lastDurationMs,
  sessionStartedAt,
}) {
  const data = { version, totalOutputTokens, totalDurationMs, lastRunTokens, lastTps, lastDurationMs };
  if (sessionStartedAt !== undefined) data.sessionStartedAt = sessionStartedAt;
  return {
    type: "custom",
    customType: STATE_TYPE,
    data,
  };
}

function completedState(tokens, durationMs) {
  return stateEntry({
    totalOutputTokens: tokens,
    totalDurationMs: durationMs,
    lastRunTokens: tokens,
    lastTps: tokens / (durationMs / 1000),
    lastDurationMs: durationMs,
  });
}

function completedStateV2(tokens, durationMs, sessionStartedAt) {
  return stateEntry({
    version: 2,
    totalOutputTokens: tokens,
    totalDurationMs: durationMs,
    lastRunTokens: tokens,
    lastTps: tokens / (durationMs / 1000),
    lastDurationMs: durationMs,
    sessionStartedAt,
  });
}

function latestState(branch) {
  return branch.findLast((entry) => entry.type === "custom" && entry.customType === STATE_TYPE)?.data;
}

async function loadInstance(reason, state) {
  const runtime = createExtensionRuntime();
  runtime.appendEntry = (customType, data) => {
    const entry = { type: "custom", customType, data };
    state.branch.push(entry);
    if (state.allEntries !== state.branch) state.allEntries.push(entry);
  };

  const result = await loadExtensionsCached([extensionPath], cwd, createEventBus(), runtime);
  assert.deepEqual(result.errors, []);
  const extension = result.extensions[0];
  const ctx = {
    cwd,
    model: { id: "test", contextWindow: 1_000_000 },
    thinkingLevel: "off",
    getContextUsage: () => ({ contextWindow: 1_000_000, percent: 0 }),
    sessionManager: {
      getBranch: () => state.branch,
      getEntries: () => state.allEntries,
      getSessionName: () => undefined,
    },
    ui: { setFooter: (factory) => { state.footerFactory = factory; } },
  };

  await emit(extension, "session_start", { type: "session_start", reason }, ctx);
  return { extension, ctx, getFooter: () => state.footerFactory };
}

async function emit(extension, eventName, event, ctx) {
  for (const handler of extension.handlers.get(eventName) ?? []) {
    await handler(event, ctx);
  }
}

async function completeRun(instance, tokens) {
  await emit(instance.extension, "agent_start", { type: "agent_start" }, instance.ctx);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await emit(instance.extension, "message_end", {
    type: "message_end",
    message: { role: "assistant", usage: { output: tokens } },
  }, instance.ctx);
  await emit(instance.extension, "agent_end", { type: "agent_end", messages: [] }, instance.ctx);
}

function runTps(instance) {
  const component = instance.getFooter()(
    { requestRender() {} },
    { fg: (_name, text) => text },
    {
      getAvailableProviderCount: () => 1,
      getGitBranch: () => undefined,
      getExtensionStatuses: () => new Map(),
    },
  );
  const line = component.render(160).find((row) => row.includes("⚡"));
  const match = line?.match(/⚡\uFE0E?(\d+)\/(\d+)/);
  return { run: Number(match?.[1]), avg: Number(match?.[2]) };
}

test.beforeEach(() => clearExtensionCache());

test("a new session without a snapshot starts from zero", async () => {
  const state = { branch: [], allEntries: [] };
  const instance = await loadInstance("new", state);
  await completeRun(instance, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 50);
});

test("resume restores that session's active-branch snapshot", async () => {
  const old = completedState(100, 1_000);
  const state = { branch: [old], allEntries: [old] };
  const resumed = await loadInstance("resume", state);
  await completeRun(resumed, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 150);
});

test("resume followed by reload preserves the same totals", async () => {
  const old = completedState(100, 1_000);
  const state = { branch: [old], allEntries: [old] };
  await loadInstance("resume", state);
  clearExtensionCache();
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 150);
});

test("startup restores an existing session and resets a fresh one", async () => {
  const existing = completedState(100, 1_000);
  const existingState = { branch: [existing], allEntries: [existing] };
  const resumedAtStartup = await loadInstance("startup", existingState);
  await completeRun(resumedAtStartup, 50);
  assert.equal(latestState(existingState.branch).totalOutputTokens, 150);

  clearExtensionCache();
  const freshState = { branch: [], allEntries: [] };
  const freshStartup = await loadInstance("startup", freshState);
  await completeRun(freshStartup, 50);
  assert.equal(latestState(freshState.branch).totalOutputTokens, 50);
});

test("fork restores the inherited active-branch snapshot", async () => {
  const inherited = completedState(100, 1_000);
  const state = { branch: [inherited], allEntries: [inherited] };
  const forked = await loadInstance("fork", state);
  await completeRun(forked, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 150);
});

test("reload ignores newer snapshots from abandoned branches", async () => {
  const active = completedState(100, 1_000);
  const abandoned = completedState(200, 2_000);
  const state = { branch: [active], allEntries: [active, abandoned] };
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 150);
});

test("tree navigation restores the selected branch before the next run", async () => {
  const branchA = [completedState(100, 1_000)];
  const branchB = [completedState(200, 2_000)];
  const state = { branch: branchB, allEntries: [...branchA, ...branchB] };
  const instance = await loadInstance("reload", state);

  state.branch = branchA;
  await emit(instance.extension, "session_tree", {
    type: "session_tree",
    oldLeafId: "branch-b",
    newLeafId: "branch-a",
  }, instance.ctx);
  await completeRun(instance, 50);
  assert.equal(latestState(branchA).totalOutputTokens, 150);
});

test("an invalid newest snapshot resets instead of falling back to stale state", async () => {
  const valid = completedState(100, 1_000);
  const invalid = stateEntry({
    totalOutputTokens: 200,
    totalDurationMs: 2_000,
    lastRunTokens: 200,
    lastTps: "invalid",
    lastDurationMs: 2_000,
  });
  const state = { branch: [valid, invalid], allEntries: [valid, invalid] };
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 50);
});

test("an unsupported newest snapshot does not roll back to an older schema", async () => {
  const valid = completedState(100, 1_000);
  const unsupported = stateEntry({
    version: 4,
    totalOutputTokens: 200,
    totalDurationMs: 2_000,
    lastRunTokens: 200,
    lastTps: 100,
    lastDurationMs: 2_000,
  });
  const state = { branch: [valid, unsupported], allEntries: [valid, unsupported] };
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 50);
});

test("non-object state data does not fall back to an older snapshot", async () => {
  const valid = completedState(100, 1_000);
  const invalid = { type: "custom", customType: STATE_TYPE, data: "invalid" };
  const state = { branch: [valid, invalid], allEntries: [valid, invalid] };
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 50);
});

test("internally inconsistent state is rejected atomically", async () => {
  const valid = completedState(100, 1_000);
  const invalid = stateEntry({
    totalOutputTokens: 100,
    totalDurationMs: 1_000,
    lastRunTokens: 0,
  });
  const state = { branch: [valid, invalid], allEntries: [valid, invalid] };
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 50);
});

test("a fresh session starts the session timer and persists it as version 3", async () => {
  const state = { branch: [], allEntries: [] };
  const before = Date.now();
  const instance = await loadInstance("new", state);
  await completeRun(instance, 50);
  const snapshot = latestState(state.branch);
  assert.equal(snapshot.version, 3);
  assert.ok(snapshot.sessionStartedAt >= before && snapshot.sessionStartedAt <= Date.now());
});

test("resume restores the session's original start time", async () => {
  const startedAt = Date.now() - 48 * 3600 * 1000;
  const old = completedStateV2(100, 1_000, startedAt);
  const state = { branch: [old], allEntries: [old] };
  const resumed = await loadInstance("resume", state);
  await completeRun(resumed, 50);
  assert.equal(latestState(state.branch).sessionStartedAt, startedAt);
});

test("reload keeps the session start time across module reloads", async () => {
  const startedAt = Date.now() - 3_600_000;
  const old = completedStateV2(100, 1_000, startedAt);
  const state = { branch: [old], allEntries: [old] };
  await loadInstance("resume", state);
  clearExtensionCache();
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).sessionStartedAt, startedAt);
});

test("fork inherits the source session's start time", async () => {
  const startedAt = Date.now() - 7_200_000;
  const inherited = completedStateV2(100, 1_000, startedAt);
  const state = { branch: [inherited], allEntries: [inherited] };
  const forked = await loadInstance("fork", state);
  await completeRun(forked, 50);
  assert.equal(latestState(state.branch).sessionStartedAt, startedAt);
});

test("tree navigation keeps the session start time", async () => {
  const startedAt = Date.now() - 7_200_000;
  const branchA = [completedStateV2(100, 1_000, startedAt)];
  const branchB = [completedStateV2(200, 2_000, startedAt)];
  const state = { branch: branchB, allEntries: [...branchA, ...branchB] };
  const instance = await loadInstance("reload", state);

  state.branch = branchA;
  await emit(instance.extension, "session_tree", {
    type: "session_tree",
    oldLeafId: "branch-b",
    newLeafId: "branch-a",
  }, instance.ctx);
  await completeRun(instance, 50);
  assert.equal(latestState(branchA).sessionStartedAt, startedAt);
});

test("a version 1 snapshot (no session start) starts the timer fresh", async () => {
  const old = completedState(100, 1_000);
  const state = { branch: [old], allEntries: [old] };
  const before = Date.now();
  const resumed = await loadInstance("resume", state);
  await completeRun(resumed, 50);
  const snapshot = latestState(state.branch);
  assert.equal(snapshot.version, 3);
  assert.ok(snapshot.sessionStartedAt >= before && snapshot.sessionStartedAt <= Date.now());
});

test("a version 2 snapshot with an invalid session start is rejected", async () => {
  const valid = completedStateV2(100, 1_000, Date.now() - 60_000);
  const invalid = stateEntry({
    version: 2,
    totalOutputTokens: 200,
    totalDurationMs: 2_000,
    lastRunTokens: 200,
    lastTps: 100,
    lastDurationMs: 2_000,
    sessionStartedAt: -5,
  });
  const state = { branch: [valid, invalid], allEntries: [valid, invalid] };
  const reloaded = await loadInstance("reload", state);
  await completeRun(reloaded, 50);
  assert.equal(latestState(state.branch).totalOutputTokens, 50);
});

test("live TPS updates while the provider reports zero usage during streaming", async () => {
  const state = { branch: [], allEntries: [] };
  const instance = await loadInstance("new", state);
  await emit(instance.extension, "agent_start", { type: "agent_start" }, instance.ctx);
  await emit(instance.extension, "message_start", {
    type: "message_start",
    message: { role: "assistant" },
  }, instance.ctx);
  assert.equal(runTps(instance).run, 0);

  await emit(instance.extension, "message_update", {
    type: "message_update",
    message: { role: "assistant", usage: { output: 0 } },
    assistantMessageEvent: {
      type: "text_delta",
      delta: "x".repeat(400),
      partial: { usage: { output: 0 } },
    },
  }, instance.ctx);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(runTps(instance).run > 0, "streaming TPS should update before the message ends");

  await emit(instance.extension, "message_end", {
    type: "message_end",
    message: { role: "assistant", usage: { output: 100 } },
  }, instance.ctx);
  await emit(instance.extension, "agent_end", { type: "agent_end", messages: [] }, instance.ctx);
  const snapshot = latestState(state.branch);
  assert.ok(snapshot.lastTps > 0);
  assert.equal(snapshot.totalDecodeTokens, 100);
  assert.ok(snapshot.lastDecodeMs > 0);
});

test("TPS holds during tool calls instead of decaying with wall time", async () => {
  const state = { branch: [], allEntries: [] };
  const instance = await loadInstance("new", state);
  await emit(instance.extension, "agent_start", { type: "agent_start" }, instance.ctx);
  await emit(instance.extension, "message_start", {
    type: "message_start",
    message: { role: "assistant" },
  }, instance.ctx);
  await emit(instance.extension, "message_update", {
    type: "message_update",
    message: { role: "assistant", usage: { output: 0 } },
    assistantMessageEvent: {
      type: "text_delta",
      delta: "x".repeat(400),
      partial: { usage: { output: 0 } },
    },
  }, instance.ctx);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await emit(instance.extension, "message_end", {
    type: "message_end",
    message: { role: "assistant", usage: { output: 100 } },
  }, instance.ctx);
  const during = runTps(instance).run;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(during > 0);
  assert.equal(runTps(instance).run, during, "tool time must not change the decode rate");
  await emit(instance.extension, "agent_end", { type: "agent_end", messages: [] }, instance.ctx);
});

test("a message without deltas uses message_start as its generation window", async () => {
  const state = { branch: [], allEntries: [] };
  const instance = await loadInstance("new", state);
  await emit(instance.extension, "agent_start", { type: "agent_start" }, instance.ctx);
  await emit(instance.extension, "message_start", {
    type: "message_start",
    message: { role: "assistant" },
  }, instance.ctx);
  await new Promise((resolve) => setTimeout(resolve, 5));
  await emit(instance.extension, "message_end", {
    type: "message_end",
    message: { role: "assistant", usage: { output: 100 } },
  }, instance.ctx);
  await emit(instance.extension, "agent_end", { type: "agent_end", messages: [] }, instance.ctx);
  const snapshot = latestState(state.branch);
  assert.equal(snapshot.totalDecodeTokens, 100);
  assert.ok(snapshot.lastDecodeMs > 0);
});

test("version 3 snapshots restore decode totals", async () => {
  const old = {
    type: "custom",
    customType: STATE_TYPE,
    data: {
      version: 3,
      totalOutputTokens: 100,
      totalDurationMs: 1_000,
      lastRunTokens: 100,
      lastTps: 200,
      lastDurationMs: 500,
      sessionStartedAt: Date.now() - 60_000,
      totalDecodeTokens: 100,
      totalDecodeMs: 500,
      lastDecodeTokens: 100,
      lastDecodeMs: 500,
    },
  };
  const state = { branch: [old], allEntries: [old] };
  const resumed = await loadInstance("resume", state);
  await completeRun(resumed, 50);
  const snapshot = latestState(state.branch);
  assert.equal(snapshot.totalDecodeTokens, 150);
  assert.ok(snapshot.totalDecodeMs >= 500);
});
