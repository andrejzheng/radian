import { join } from "node:path";

const args = process.argv.slice(2);
const sessionIndex = args.indexOf("--session");
let sessionFile = sessionIndex === -1 ? undefined : args[sessionIndex + 1];
let sessionName = sessionFile ? "Saved conversation" : undefined;
let thinkingLevel = "medium";
let isStreaming = args.includes("--streaming");
let stateReads = 0;
let model = {
  provider: "fake", id: "one", name: "Model One", reasoning: true, contextWindow: 4096,
  headers: { Authorization: "fake-secret" },
};
let held;
let frameTail;
let dialog;

function write(...records) {
  process.stdout.write(records.map((record) => `${JSON.stringify(record)}\n`).join(""));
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
      stateReads++;
      write(response(command, { sessionId: "fake-session", sessionFile, sessionName, model, thinkingLevel, isStreaming }));
      break;
    case "get_messages":
      // A message that completes while the snapshot is being read is both in history and in the event stream.
      if (args.includes("--event-before-messages"))
        write({ type: "message_end", message: { role: "user", content: "Raced", timestamp: 2 } });
      write(response(command, {
        messages: sessionFile ? [{ role: "user", content: `History ${stateReads}`, timestamp: 1 }] : [],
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
      write(response(command, model));
      break;
    case "set_thinking_level":
      thinkingLevel = command.level;
      write({ type: "thinking_level_changed", level: thinkingLevel }, response(command));
      break;
    case "abort":
      isStreaming = false;
      write({ type: "agent_settled", aborted: true }, response(command));
      break;
    case "prompt":
      prompt(command);
      break;
    case "extension_ui_response":
      if (dialog) {
        write({ type: "test_ui_response", response: command }, response(dialog, { disposition: "handled" }));
        dialog = undefined;
      }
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
  if (command.message === "dialog") {
    dialog = command;
    write(
      { type: "extension_ui_request", id: "notify-id", method: "notify" },
      { type: "extension_ui_request", id: "dialog-id", method: "confirm", title: "Continue?" },
    );
  } else if (command.message === "hold") {
    isStreaming = true;
    write({ type: "agent_start" }, response(command, { disposition: "started" }));
  } else if (command.message === "rename") {
    sessionName = "Renamed conversation";
    write({ type: "session_info_changed", name: sessionName }, response(command, { disposition: "handled" }));
  } else if (isStreaming) {
    write(response(command, { disposition: command.streamingBehavior === "followUp" ? "queued" : "handled" }));
  } else {
    sessionFile ??= join(process.cwd(), "fake-persisted.jsonl");
    write(
      { type: "agent_start" },
      { type: "turn_start", futureValue: 42 },
      { type: "agent_end", messages: [], willRetry: true },
      { type: "agent_settled", aborted: false },
      response(command, { disposition: "started" }),
    );
  }
}
