import { describe, expect, it } from "vitest";
import { fdPattern, rankEntries, scoreEntry } from "./files";

describe("@ file suggestions", () => {
  it("scores like pi: exact name, then prefix, then name, then path, with a bonus for directories", () => {
    expect(scoreEntry("src/app.tsx", "app.tsx", false)).toBe(100);
    expect(scoreEntry("src/app.tsx", "ap", false)).toBe(80);
    expect(scoreEntry("src/main/app.ts", "pp", false)).toBe(50);
    expect(scoreEntry("src/main/app.ts", "main", false)).toBe(30);
    expect(scoreEntry("src/main", "main", true)).toBe(110);
    expect(scoreEntry("src/app.tsx", "zzz", false)).toBe(0);
  });

  it("escapes the query and lets a / match across path segments", () => {
    expect(fdPattern("a.b")).toBe("a\\.b");
    expect(fdPattern("src/ma")).toBe("src[\\\\/]ma");
    expect(fdPattern("src/")).toBe("src[\\\\/]");
  });

  it("ranks by score, then depth, then length, dropping duplicates and misses", () => {
    const ranked = rankEntries(
      [
        { path: "deep/nested/app.ts", isDirectory: false },
        { path: "app.ts", isDirectory: false },
        { path: "app.ts", isDirectory: false },
        { path: "apps", isDirectory: true },
        { path: "readme.md", isDirectory: false },
      ],
      "app",
    );
    expect(ranked.map((e) => e.path)).toEqual(["apps", "app.ts", "deep/nested/app.ts"]);
  });
});
