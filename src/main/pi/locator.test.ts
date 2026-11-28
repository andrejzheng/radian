import { describe, expect, it } from "vitest";
import { classify, findExecutable, parseVersion } from "./locator";

describe("parseVersion", () => {
  it("reads whole version lines", () => {
    expect(parseVersion("1.7.0\n")).toBe("1.7.0");
    expect(parseVersion("v1.7.0")).toBe("1.7.0");
    expect(parseVersion("pi 1.6.0-beta.1\n")).toBe("1.6.0-beta.1");
  });
  it("ignores numbers inside other text", () => {
    expect(parseVersion("Warning: using Node.js v24.22.2")).toBeUndefined();
    expect(parseVersion("command not found")).toBeUndefined();
  });
});

describe("classify", () => {
  it("accepts the minimum and newer versions", () => {
    expect(classify("/bin/pi", "1.5.2", "", "1.5.2").state).toBe("ready");
    expect(classify("/bin/pi", "2.0.0", "", "1.5.2").state).toBe("ready");
  });
  it("flags older versions", () => {
    expect(classify("/bin/pi", "1.4.9", "", "1.5.2")).toEqual({
      state: "outdated",
      path: "/bin/pi",
      version: "1.4.9",
      minimum: "1.5.2",
    });
  });
  it("never reads a version from stderr", () => {
    const status = classify("/bin/pi", "", "v24.22.2", "1.5.2");
    expect(status).toEqual({
      state: "unrecognized",
      path: "/bin/pi",
      output: "v24.22.2",
      minimum: "1.5.2",
    });
  });
});

describe("findExecutable", () => {
  it("returns the first executable match in PATH order", async () => {
    const present = new Set(["/b/pi", "/c/pi"]);
    const found = await findExecutable("pi", "/a::/b:/c", async (path) =>
      present.has(path),
    );
    expect(found).toBe("/b/pi");
  });
  it("returns undefined when nothing matches", async () => {
    expect(await findExecutable("pi", "/a", async () => false)).toBeUndefined();
  });
});
