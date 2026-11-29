import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const sessionIndex = args.indexOf("--session");
const sessionFile = sessionIndex === -1
  ? args.includes("--missing-session-directory")
    ? join(process.cwd(), "not-created", "fake-persisted.jsonl")
    : join(process.cwd(), "fake-persisted.jsonl")
  : args[sessionIndex + 1];
let persisted = existsSync(sessionFile);
const entries = persisted
  ? readFileSync(sessionFile, "utf8").split("\n").filter(Boolean).map((line) => {
      try { return JSON.parse(line); } catch { return undefined; }
    }).filter((entry) => entry && entry.type !== "session")
  : [];
let sessionName = entries.findLast((entry) => entry.type === "session_info")?.name;
let thinkingLevel = "medium";
let isStreaming = args.includes("--streaming");
let rejectedCursor = false;
let model = {
  provider: "fake", id: "one", name: "Model One", reasoning: true, contextWindow: 4096, input: ["text", "image"],
  headers: { Authorization: "fake-secret" },
};
let held;
let frameTail;
const queue = { steering: [], followUp: [] };

function encode(record) {
  return `${JSON.stringify(record)}\n`;
}

function write(...records) {
  process.stdout.write(records.map(encode).join(""));
}

function addEntry(type, fields) {
  const entry = { type, id: randomUUID(), parentId: entries.at(-1)?.id ?? null, ...fields };
  entries.push(entry);
  if (persisted) {
    appendFileSync(sessionFile, encode(entry));
  } else if (type === "message") {
    if (args.includes("--missing-session-directory")) {
      mkdirSync(join(process.cwd(), "not-created"), { recursive: true });
    }
    const header = { type: "session", version: 3, id: "fake-session" };
    writeFileSync(sessionFile, [header, ...entries].map(encode).join(""), { flag: "wx" });
    persisted = true;
  }
}

function addMessage(content) {
  addEntry("message", { message: { role: "user", content, timestamp: 2 } });
}

function response(command, data) {
  return { type: "response", id: command.id, command: command.type, success: true, data };
}

function crash() {
  process.stderr.write(`discarded diagnostic\n${"x".repeat(5000)}\nfake crash tail\n    at fake (/test.js:1:1)\n`, () =>
    process.exit(7),
  );
}

if (args.includes("--exit-immediately")) {
  crash();
} else {
  if (args.includes("--ignore-eof")) {
    process.on("SIGTERM", () => write({ type: "test_sigterm" }));
    setInterval(() => {}, 1000);
  }

  let pending = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) handle(JSON.parse(line));
  });
}

function handle(command) {
  switch (command.type) {
    case "get_state":
      if (args.includes("--ignore-get-state")) {
        write({ type: "test_get_state_received" });
        break;
      }
      write(response(command, { sessionId: "fake-session", sessionFile, sessionName, model, thinkingLevel, isStreaming }));
      break;
    case "get_entries": {
      const index = entries.findIndex(({ id }) => id === command.since);
      if (command.since !== undefined && (index === -1 || args.includes("--reject-first-cursor") && !rejectedCursor)) {
        rejectedCursor = true;
        write({ type: "response", id: command.id, command: command.type, success: false,
          error: `Entry not found: ${command.since}` });
      } else {
        write(response(command, { entries: entries.slice(index + 1), leafId: entries.at(-1)?.id ?? null }));
      }
      break;
    }
    case "get_messages":
      // A message that completes while the snapshot is being read is both in history and in the event stream.
      if (args.includes("--event-before-messages"))
        write({ type: "message_end", message: { role: "user", content: "Raced", timestamp: 2 } });
      write(response(command, {
        messages: entries.filter(({ type }) => type === "message").map(({ message }) => message),
      }));
      break;
    case "get_available_models":
      write(response(command, { models: [model] }));
      break;
    case "get_available_thinking_levels":
      write(response(command, { levels: ["off", "medium", "high"] }));
      break;
    case "set_model":
      model = { ...model, provider: command.provider, id: command.modelId };
      addEntry("model_change", { provider: command.provider, modelId: command.modelId });
      write(response(command, model));
      break;
    case "set_thinking_level":
      thinkingLevel = command.level;
      addEntry("thinking_level_change", { thinkingLevel });
      write({ type: "thinking_level_changed", level: thinkingLevel }, response(command));
      break;
    case "get_session_stats":
      write(response(command, {
        sessionFile, sessionId: "fake-session", userMessages: 1, assistantMessages: 2, toolCalls: 3, toolResults: 3,
        totalMessages: 6, tokens: { input: 100, output: 20, cacheRead: 50, cacheWrite: 5, total: 175 }, cost: 0.25,
        contextUsage: { tokens: null, contextWindow: 4096, percent: null },
      }));
      break;
    case "compact": {
      const result = { summary: command.customInstructions ?? "summary", firstKeptEntryId: "x", tokensBefore: 3000, estimatedTokensAfter: 400 };
      write({ type: "compaction_start", reason: "manual" });
      const finish = () => write(
        { type: "compaction_end", reason: "manual", result, aborted: false, willRetry: false },
        response(command, result),
      );
      if (args.includes("--slow-compact")) setTimeout(finish, 300);
      else finish();
      break;
    }
    case "clear_queue": {
      const cleared = { steering: [...queue.steering], followUp: [...queue.followUp] };
      queue.steering = [];
      queue.followUp = [];
      const reply = () => write({ type: "queue_update", steering: [], followUp: [] }, response(command, cleared));
      if (args.includes("--slow-clear-queue")) setTimeout(reply, 200);
      else reply();
      break;
    }
    case "abort":
      if (args.includes("--fail-abort")) {
        write({ type: "response", id: command.id, command: "abort", success: false, error: "abort failed" });
        break;
      }
      write({ type: "test_abort", queued: queue.steering.length + queue.followUp.length });
      isStreaming = false;
      if (args.includes("--dialog-on-abort"))
        write({ type: "extension_ui_request", id: "late-dialog", method: "confirm", title: "Stop anyway?" });
      write({ type: "agent_settled", aborted: true }, response(command));
      break;
    case "prompt":
      prompt(command);
      break;
    case "extension_ui_response":
      write({ type: "test_ui_response", response: command });
      break;
    case "frame": {
      const body = Buffer.from(`${JSON.stringify(response(command, "a\u2028b\u2029界"))}\r\n`);
      const split = body.indexOf(Buffer.from("\u2028")) + 1;
      frameTail = body.subarray(split);
      process.stdout.write(body.subarray(0, split));
      break;
    }
    case "finish_frame":
      process.stdout.write(Buffer.concat([
        frameTail,
        Buffer.from('stray log\r\n{"type":"response","command":"parse","success":false,"error":"bad input"}\n{"type":"test_event","value":"intact"}\r\n'),
      ]));
      break;
    case "hold":
      held = command;
      break;
    case "release":
      write(response(command, "second"), response(held, "first"));
      break;
    case "fail":
      write({ type: "response", id: command.id, command: command.type, success: false, error: "fake request failed" });
      break;
    case "silent":
      break;
    case "crash":
      crash();
      break;
    case "ping":
      write(response(command, command.value));
      break;
    default:
      throw new Error(`Unknown fake command: ${command.type}`);
  }
}

function prompt(command) {
  if (command.images) write({ type: "test_prompt", message: command.message, images: command.images });
  if (command.message.startsWith("ui ")) {
    const requests = JSON.parse(command.message.slice(3));
    write(
      ...requests.map((request) => ({ type: "extension_ui_request", ...request })),
      response(command, { disposition: "handled" }),
    );
  } else if (command.message === "slow-hook") {
    // An input hook still running: pi has not answered yet.
    setTimeout(() => write(response(command, { disposition: "handled" })), 300);
  } else if (command.message === "settle") {
    isStreaming = false;
    write({ type: "agent_settled", aborted: false }, response(command, { disposition: "handled" }));
  } else if (command.message === "late-start") {
    // pi may accept a prompt before agent_start (for example while an extension hook runs).
    addMessage(command.message);
    isStreaming = true;
    write(response(command, { disposition: "started" }));
  } else if (command.message === "hold") {
    addMessage(command.message);
    isStreaming = true;
    write({ type: "agent_start" }, response(command, { disposition: "started" }));
  } else if (command.message === "rename") {
    sessionName = "Renamed conversation";
    addEntry("session_info", { name: sessionName });
    write({ type: "session_info_changed", name: sessionName }, response(command, { disposition: "handled" }));
  } else if (isStreaming) {
    queue[command.streamingBehavior === "followUp" ? "followUp" : "steering"].push(command.message);
    write({ type: "queue_update", ...queue }, response(command, { disposition: "queued" }));
  } else {
    addMessage(command.message);
    write(
      { type: "agent_start" },
      { type: "turn_start", futureValue: 42 },
      { type: "agent_end", messages: [], willRetry: true },
      { type: "agent_settled", aborted: false },
      response(command, { disposition: "started" }),
    );
  }
}
