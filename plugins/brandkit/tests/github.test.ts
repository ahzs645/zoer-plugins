import { describe, expect, test } from "bun:test";
import { githubRef, githubRepository } from "../src/github";

describe("public GitHub repositories", () => {
  test("normalizes repositories and rejects credentials, other hosts and arbitrary URLs", () => {
    expect(githubRepository("https://github.com/team/brands.git")).toEqual({ owner: "team", repo: "brands" });
    expect(githubRepository("team/brands")).toEqual({ owner: "team", repo: "brands" });
    expect(githubRepository(" https://github.com/team/brands/ ")).toEqual({ owner: "team", repo: "brands" });
    for (const value of ["http://github.com/team/brands", "https://secret@github.com/team/brands", "https://token:x@github.com/team/brands", "https://localhost/a/b", "https://github.com/team/brands?token=x", "team/..", "https://github.com/team/brands/tree/main", "https://gitlab.com/team/brands", "https://github.com.evil.example/team/brands", 7, "x".repeat(501)]) {
      expect(() => githubRepository(value)).toThrow();
    }
  });
  test("accepts branch, tag or commit refs without whitespace or controls", () => {
    expect(githubRef(undefined)).toBeUndefined();
    expect(githubRef("")).toBeUndefined();
    expect(githubRef("release/v2")).toBe("release/v2");
    for (const ref of ["main branch", "a\nb", "a\u0000", "x".repeat(201), 3]) expect(() => githubRef(ref)).toThrow("whitespace");
  });
});
