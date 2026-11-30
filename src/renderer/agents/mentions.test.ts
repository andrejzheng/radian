import { describe, expect, it } from "vitest";
import { mentionAt, mentionText } from "./mentions";

describe("@ mentions", () => {
  it("finds the @ token that ends at the caret", () => {
    expect(mentionAt("@")).toEqual({ start: 0, query: "", quoted: false });
    expect(mentionAt("look at @src/ma")).toEqual({ start: 8, query: "src/ma", quoted: false });
    expect(mentionAt("看看@a")).toBeUndefined();
    expect(mentionAt("看看，@a")).toEqual({ start: 3, query: "a", quoted: false });
    expect(mentionAt("(see @src")).toEqual({ start: 5, query: "src", quoted: false });
    expect(mentionAt('open @"my dir/fi')).toEqual({ start: 5, query: "my dir/fi", quoted: true });
  });

  it("ignores @ inside words and after a finished mention", () => {
    expect(mentionAt("mail me@example.com")).toBeUndefined();
    expect(mentionAt("@src/app.ts ")).toBeUndefined();
    expect(mentionAt('@"a b" ')).toBeUndefined();
    expect(mentionAt("")).toBeUndefined();
  });

  it("keeps folders open for more suggestions and ends files with a space", () => {
    expect(mentionText("src", true, false)).toBe("@src/");
    expect(mentionText("src/app.ts", false, false)).toBe("@src/app.ts ");
    expect(mentionText("my dir/a.md", false, false)).toBe('@"my dir/a.md" ');
    expect(mentionText("my dir", true, false)).toBe('@"my dir/');
    expect(mentionText("a.md", false, true)).toBe('@"a.md" ');
  });
});
