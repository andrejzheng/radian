// Checks every pi RPC feature Radian relies on against a given pi, using a local mock model, so no
// real provider is called and the user's ~/.pi is never touched (pi runs with a temporary agent dir).
// Use it to confirm MIN_PI_VERSION or a new pi release:
//   pnpm probe:pi <path to pi's dist/cli.js>
// An older release can be installed for this with
//   npm install --prefix <dir> --ignore-scripts @earendil-works/pi-coding-agent@<version>
import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { fileURLToPath } from "node:url";

const [cli, bridge = fileURLToPath(new URL("../src/main/agents/bridge/radian-bridge.js", import.meta.url))] =
  process.argv.slice(2);
if (!cli) {
  console.error("usage: pnpm probe:pi <path to pi's dist/cli.js>");
  process.exit(2);
}
const root = mkdtempSync(join(process.env.PROBE_TMP ?? tmpdir(), "pi-probe-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
mkdirSync(agentDir, { recursive: true });
mkdirSync(project, { recursive: true });

// --- mock OpenAI-compatible model -------------------------------------------------------------
let slow = 0;
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    const request = JSON.parse(body || "{}");
    const last = JSON.stringify(request.messages?.at(-1) ?? "");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish = null) =>
      res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m",
        choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
    if (last.includes("SLOW") && !last.includes("tool")) await new Promise((r) => setTimeout(r, slow));
    if (last.includes("USE_TOOL") && request.messages.at(-1).role === "user") {
      send({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function",
        function: { name: "bash", arguments: JSON.stringify({ command: "echo probe" }) } }] });
      send({}, "tool_calls");
    } else {
      send({ role: "assistant", content: "ok " });
      send({ content: "done" });
      send({}, "stop");
    }
    res.write(`data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "m", choices: [],
      usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 } })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;

writeFileSync(join(agentDir, "models.json"), JSON.stringify({
  providers: { mock: { baseUrl: `http://127.0.0.1:${port}/v1`, api: "openai-completions", apiKey: "x",
    models: [{ id: "m", name: "Mock", input: ["text", "image"], contextWindow: 8000, maxTokens: 1000,
      cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 } }] } },
}));
writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProvider: "mock", defaultModel: "m", quietStartup: true,
  compaction: { enabled: false, keepRecentTokens: 200, reserveTokens: 100 } }));
const dialogExt = join(root, "dialog-ext.js");
writeFileSync(dialogExt, `export default function (pi) {
  pi.registerCommand("probe-confirm", { handler: async (_a, ctx) => {
    const v = await ctx.ui.confirm("Probe?", "msg", { timeout: 5000 });
    ctx.ui.notify("confirm=" + v, "info");
  } });
}`);

// --- RPC client --------------------------------------------------------------------------------
const child = spawn(process.execPath, [cli, "--mode", "rpc", "-e", bridge, "-e", dialogExt], {
  cwd: project, env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" }, stdio: "pipe",
});
let stderr = "";
child.stderr.on("data", (d) => (stderr += d));
const decoder = new StringDecoder("utf8");
let buffer = "";
const events = [];
const pending = new Map();
let n = 0;
child.stdout.on("data", (chunk) => {
  buffer += decoder.write(chunk);
  for (let i; (i = buffer.indexOf("\n")) !== -1; ) {
    const line = buffer.slice(0, i).replace(/\r$/, "");
    buffer = buffer.slice(i + 1);
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    if (record.type === "response" && pending.has(record.id)) { pending.get(record.id)(record); pending.delete(record.id); }
    else events.push(record);
  }
});
const request = (type, params = {}, timeout = 20000) => new Promise((resolve, reject) => {
  const id = `r${++n}`;
  const timer = setTimeout(() => reject(new Error(`${type} timed out`)), timeout);
  pending.set(id, (r) => { clearTimeout(timer); resolve(r); });
  child.stdin.write(JSON.stringify({ ...params, type, id }) + "\n");
});
const send = (record) => child.stdin.write(JSON.stringify(record) + "\n");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(predicate, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const hit = events.find(predicate); if (hit) return hit; await wait(50); }
  throw new Error("event not seen");
}
const results = [];
async function check(name, fn) {
  try { const detail = await fn(); results.push({ name, ok: true, detail }); }
  catch (error) { results.push({ name, ok: false, detail: String(error.message ?? error) }); }
}
const ok = (r) => { if (!r.success) throw new Error(r.error); return r.data; };

// --- checks ------------------------------------------------------------------------------------
await check("get_state", async () => {
  const s = ok(await request("get_state"));
  if (!s.model || s.model.provider !== "mock") throw new Error("no mock model: " + JSON.stringify(s.model));
  return { sessionFile: !!s.sessionFile, isStreaming: s.isStreaming, hasIsCompacting: "isCompacting" in s };
});
await check("get_available_models has input", async () => {
  const { models } = ok(await request("get_available_models"));
  const m = models.find((x) => x.provider === "mock");
  if (!Array.isArray(m?.input)) throw new Error("no input field");
  return m.input;
});
await check("thinking levels", async () => ok(await request("get_available_thinking_levels")).levels);
await check("prompt starts a run and settles", async () => {
  events.length = 0;
  const r = ok(await request("prompt", { message: "hello", streamingBehavior: "steer" }));
  if (r.disposition !== "started") throw new Error("disposition " + r.disposition);
  await until((e) => e.type === "agent_settled");
  const deltas = events.filter((e) => e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta").length;
  return { disposition: r.disposition, deltas, settled: true };
});
await check("prompt with image", async () => {
  events.length = 0;
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const r = ok(await request("prompt", { message: "see", streamingBehavior: "steer", images: [{ type: "image", data: png, mimeType: "image/png" }] }));
  await until((e) => e.type === "agent_settled");
  return r.disposition;
});
await check("tool call events", async () => {
  events.length = 0;
  ok(await request("prompt", { message: "USE_TOOL", streamingBehavior: "steer" }));
  await until((e) => e.type === "agent_settled");
  const start = events.find((e) => e.type === "tool_execution_start");
  const end = events.find((e) => e.type === "tool_execution_end");
  if (!start || !end) throw new Error("no tool events");
  return { tool: start.toolName };
});
await check("queue: steer, followUp, clear_queue, abort", async () => {
  events.length = 0;
  slow = 4000;
  ok(await request("prompt", { message: "SLOW", streamingBehavior: "steer" }));
  await until((e) => e.type === "agent_start");
  const a = ok(await request("prompt", { message: "s1", streamingBehavior: "steer" }));
  const b = ok(await request("prompt", { message: "f1", streamingBehavior: "followUp" }));
  await until((e) => e.type === "queue_update" && e.followUp?.length === 1);
  const cleared = ok(await request("clear_queue"));
  ok(await request("abort", {}, 30000));
  const settled = await until((e) => e.type === "agent_settled");
  slow = 0;
  return { a: a.disposition, b: b.disposition, cleared, aborted: settled.aborted };
});
await check("get_session_stats contextUsage", async () => {
  const s = ok(await request("get_session_stats"));
  if (!s.tokens || !("cost" in s)) throw new Error("missing tokens/cost");
  return { contextUsage: s.contextUsage };
});
let firstUser;
await check("get_entries with since and leafId", async () => {
  const all = ok(await request("get_entries"));
  if (!("leafId" in all)) throw new Error("no leafId");
  firstUser = all.entries.find((e) => e.type === "message" && e.message?.role === "user");
  const since = ok(await request("get_entries", { since: all.entries[1].id }));
  return { entries: all.entries.length, since: since.entries.length };
});
await check("get_commands lists bridge with path", async () => {
  const { commands } = ok(await request("get_commands"));
  const c = commands.find((x) => x.name === "radian-navigate");
  if (!c) throw new Error("bridge command missing");
  if (c.source !== "extension" || c.sourceInfo?.path !== bridge) throw new Error("sourceInfo " + JSON.stringify(c.sourceInfo) + " source " + c.source);
  return "ok";
});
await check("bridge navigate to first user message", async () => {
  events.length = 0;
  const r = ok(await request("prompt", { message: `/radian-navigate ${JSON.stringify({ targetId: firstUser.id })}` }));
  const status = await until((e) => e.type === "extension_ui_request" && e.method === "setStatus" && e.statusKey === "radian-bridge" && e.statusText);
  const result = JSON.parse(status.statusText);
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  const { messages } = ok(await request("get_messages"));
  const { leafId } = ok(await request("get_entries"));
  return { disposition: r.disposition, messagesAfter: messages.length, leafIsParent: leafId === firstUser.parentId };
});
await check("bridge lists login providers", async () => {
  events.length = 0;
  const { commands } = ok(await request("get_commands"));
  if (!commands.some((c) => c.name === "radian-providers" && c.source === "extension" && c.sourceInfo?.path === bridge))
    throw new Error("provider bridge command missing");
  const requestId = "probe-providers";
  const { disposition } = ok(await request("prompt", { message: `/radian-providers ${requestId}` }));
  const status = await until((e) => e.type === "extension_ui_request" && e.method === "setStatus" && e.statusKey === "radian-bridge" && e.statusText);
  const result = JSON.parse(status.statusText);
  if (result.status === "error") throw new Error(result.message);
  // The mock's model configuration is not an interactive login method.
  if (disposition !== "handled" || result.requestId !== requestId || result.status !== "ok" || !Array.isArray(result.providers))
    throw new Error("invalid provider bridge result");
  return { count: result.providers.length };
});
await check("extension dialog round trip", async () => {
  events.length = 0;
  const pendingPrompt = request("prompt", { message: "/probe-confirm" });
  const dialog = await until((e) => e.type === "extension_ui_request" && e.method === "confirm");
  send({ type: "extension_ui_response", id: dialog.id, confirmed: true });
  const r = ok(await pendingPrompt);
  const note = await until((e) => e.type === "extension_ui_request" && e.method === "notify");
  return { timeout: dialog.timeout, disposition: r.disposition, notify: note.message };
});
await check("compact", async () => {
  for (const m of ["one", "two", "three", "four"]) {
    events.length = 0;
    ok(await request("prompt", { message: m + " " + "x".repeat(3000), streamingBehavior: "steer" }));
    await until((e) => e.type === "agent_settled");
  }
  events.length = 0;
  const r = await request("compact", {}, 60000);
  const start = events.find((e) => e.type === "compaction_start");
  const end = events.find((e) => e.type === "compaction_end");
  if (!r.success) return { error: r.error, start: start?.reason };
  return { tokensBefore: r.data.tokensBefore, startReason: start?.reason, endHasResult: !!end?.result };
});

child.stdin.end();
await wait(500);
child.kill();
server.close();
await wait(300);
rmSync(root, { recursive: true, force: true });
for (const { name, ok, detail } of results) console.log(`${ok ? "PASS" : "FAIL"}  ${name}  ${JSON.stringify(detail)}`);
if (stderr.trim()) console.log(`\npi stderr (tail):\n${stderr.slice(-800)}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
