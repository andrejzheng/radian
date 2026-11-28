import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RpcClient } from "./rpc-client";

const fixture = fileURLToPath(new URL("./fixtures/fake-pi.mjs", import.meta.url));
const children = new Map<ChildProcessWithoutNullStreams, RpcClient>();

function launch(...args: string[]) {
  const child = spawn(process.execPath, [fixture, ...args], { env: {}, stdio: "pipe" });
  const onEvent = vi.fn();
  const onExtensionUi = vi.fn();
  const onExit = vi.fn();
  const client = new RpcClient(child, { onEvent, onExtensionUi, onExit });
  children.set(child, client);
  return { child, client, onEvent, onExtensionUi, onExit };
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(Array.from(children, ([child, client]) => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    return client.close();
  }));
  children.clear();
});

describe("RpcClient", () => {
  it("joins chunks split within UTF-8, uses LF framing, and skips stray and uncorrelated records", async () => {
    const { child, client, onEvent } = launch();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fragment = once(child.stdout, "data");
    const result = client.request<string>("frame");
    const [chunk] = await fragment;
    expect(chunk.at(-1)).toBe(0xe2);
    await client.send({ type: "finish_frame" });
    await expect(result).resolves.toBe("a\u2028b\u2029界");
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: "test_event", value: "intact" });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("correlates out-of-order responses by id", async () => {
    const { client } = launch();
    const order: string[] = [];
    const first = client.request<string>("hold").then((value) => order.push(value));
    const second = client.request<string>("release").then((value) => order.push(value));
    await Promise.all([first, second]);
    expect(order).toEqual(["second", "first"]);
  });

  it("waits for drain before completing a backpressured request or writing the next one", async () => {
    const { child, client } = launch();
    const write = child.stdin.write.bind(child.stdin);
    const spy = vi.spyOn(child.stdin, "write").mockImplementationOnce((value) => {
      write(value);
      return false;
    });
    const reply = once(child.stdout, "data");
    const settled = vi.fn();
    const first = client.request("ping", { value: 1 }).then(settled);
    const second = client.request("ping", { value: 2 });
    await reply;
    expect(spy).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
    child.stdin.emit("drain");
    await first;
    expect(settled).toHaveBeenCalledExactlyOnceWith(1);
    await expect(second).resolves.toBe(2);
  });

  it("uses the pi error message and rejects timed-out requests", async () => {
    const { client } = launch();
    await expect(client.request("fail")).rejects.toThrow("fake request failed");
    await expect(client.request("silent", {}, { timeoutMs: 20 })).rejects.toThrow(
      "pi silent timed out after 20 ms",
    );
    await expect(client.request("ping", { value: "still running" })).resolves.toBe("still running");
  });

  it("lets a request without a timeout wait until pi exits", async () => {
    vi.useFakeTimers();
    const { client } = launch();
    await client.request("ping");
    const waiting = client.request("silent", {}, { timeoutMs: false });
    const settled = vi.fn();
    waiting.then(settled, settled);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(settled).not.toHaveBeenCalled();
    vi.useRealTimers();
    await client.request("crash").catch(() => undefined);
    await expect(waiting).rejects.toThrow("pi exited (code 7)");
  });

  it("rejects all pending requests on exit and reports the last 4 KiB of stderr", async () => {
    const { client, onExit } = launch();
    const first = client.request("silent");
    const second = client.request("crash");
    const results = await Promise.allSettled([first, second]);
    expect(results).toEqual([
      { status: "rejected", reason: expect.any(Error) },
      { status: "rejected", reason: expect.any(Error) },
    ]);
    for (const result of results) {
      if (result.status !== "rejected") continue;
      expect(result.reason.message).toContain("pi exited (code 7)");
      expect(result.reason.message).toContain("fake crash tail");
      expect(result.reason.message).not.toContain("at fake");
    }
    expect(onExit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 7, signal: null }));
    const [{ stderr }] = onExit.mock.calls[0];
    expect(Buffer.byteLength(stderr)).toBe(4096);
    expect(stderr).not.toContain("discarded diagnostic");
    expect(stderr).toContain("fake crash tail");
  });

  it("rejects pending requests promptly on stdin errors and closes the child", async () => {
    const { child, client, onExit } = launch();
    await client.request("ping");
    const pending = client.request("silent");
    child.stdin.emit("error", new Error("broken pipe"));
    await expect(pending).rejects.toThrow("Could not write to pi: broken pipe");
    await client.close();
    expect(onExit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      code: 0,
      signal: null,
      error: expect.objectContaining({ message: "Could not write to pi: broken pipe" }),
    }));
  });

  it("closes stdin, escalates to SIGTERM then SIGKILL, and waits for the actual exit", async () => {
    vi.useFakeTimers();
    const { child, client, onEvent, onExit } = launch("--ignore-eof");
    const kill = vi.spyOn(child, "kill");
    await client.request("ping");
    const closing = client.close();
    expect(client.close()).toBe(closing);
    expect(child.stdin.writableEnded).toBe(true);
    await vi.advanceTimersByTimeAsync(4999);
    expect(kill).not.toHaveBeenCalled();
    const term = once(child.stdout, "data");
    await vi.advanceTimersByTimeAsync(1);
    await term;
    expect(onEvent).toHaveBeenCalledExactlyOnceWith({ type: "test_sigterm" });
    expect(kill).toHaveBeenCalledExactlyOnceWith("SIGTERM");
    expect(onExit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2999);
    expect(kill).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await closing;
    expect(kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    expect(onExit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: null, signal: "SIGKILL" }));
  });
});
