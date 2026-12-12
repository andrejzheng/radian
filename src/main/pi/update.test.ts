import type { net } from "electron";
import { describe, expect, it, vi } from "vitest";
import { LATEST_VERSION_URL, newerPiVersion, updatePi } from "./update";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ execFile }));

function registry(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof net.fetch;
}

describe("newerPiVersion", () => {
  it("returns pi.dev's latest release only when it is newer", async () => {
    const fetch = registry({ ok: true, version: "1.10.0", packageName: "@earendil-works/pi-coding-agent" });
    await expect(newerPiVersion("1.8.0", {}, fetch)).resolves.toBe("1.10.0");
    expect(fetch).toHaveBeenCalledWith(LATEST_VERSION_URL, expect.anything());
    await expect(newerPiVersion("1.10.0", {}, fetch)).resolves.toBeNull();
    await expect(newerPiVersion("1.11.0", {}, fetch)).resolves.toBeNull();
  });

  it("skips the lookup under pi's own offline switches", async () => {
    const fetch = registry({ version: "9.0.0" });
    await expect(newerPiVersion("1.0.0", { PI_OFFLINE: "1" }, fetch)).resolves.toBeNull();
    await expect(newerPiVersion("1.0.0", { PI_SKIP_VERSION_CHECK: "1" }, fetch)).resolves.toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects failed or malformed responses", async () => {
    await expect(newerPiVersion("1.0.0", {}, registry({}, 503))).rejects.toThrow("HTTP 503");
    await expect(newerPiVersion("1.0.0", {}, registry({ version: "latest" }))).rejects.toThrow("invalid");
    await expect(newerPiVersion("1.0.0", {}, registry(["1.2.0"]))).rejects.toThrow("invalid");
  });
});

describe("updatePi", () => {
  const runtime = async () => ({ path: "/bin/pi", env: { HOME: "/home/me" } });

  it("runs pi's self-update in the given directory without a timeout, ignoring project-local files", async () => {
    execFile.mockImplementationOnce((_path, _args, _options, done) => {
      done(null, "Updated pi from 1.8.0 to 1.10.0\n", "");
      return { stdin: { end() {} } };
    });
    await updatePi(runtime, "/home/me/.pi/agent");
    expect(execFile).toHaveBeenLastCalledWith(
      "/bin/pi",
      ["update", "--self", "--no-approve"],
      expect.objectContaining({ cwd: "/home/me/.pi/agent", env: { HOME: "/home/me" }, timeout: 0 }),
      expect.any(Function),
    );
  });

  it("fails with pi's own explanation", async () => {
    execFile.mockImplementationOnce((_path, _args, _options, done) => {
      done(Object.assign(new Error("exit"), { code: 1 }), "", "error: pi cannot self-update this installation.\n");
      return { stdin: { end() {} } };
    });
    await expect(updatePi(runtime, "/tmp")).rejects.toThrow(
      "pi update failed (1).\nerror: pi cannot self-update this installation.",
    );
  });
});
