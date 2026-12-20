import { describe, expect, it } from "vitest";
import * as Thought from "../src/Thought.js";

describe("Thought", () => {
  it("parses slash commands, tags, and mentions", () => {
    const parsed = Thought.parse(
      "/debug-triage fix flaky oauth callback @oauth-login #auth #flaky #AUTH",
      { cwd: "/repo/app", origin: "tui" },
    );

    expect(parsed.id).toMatch(/^th_/);
    expect(parsed.command).toEqual({
      name: "debug-triage",
      args: ["fix", "flaky", "oauth", "callback", "@oauth-login", "#auth", "#flaky", "#AUTH"],
    });
    expect(parsed.tags).toEqual(["auth", "flaky"]);
    expect(parsed.mentions).toEqual(["oauth-login"]);
    expect(parsed.text).toBe("fix flaky oauth callback");
    expect(parsed.cwd).toBe("/repo/app");
    expect(parsed.origin).toBe("tui");
  });

  it("handles plain thoughts without commands or markers", () => {
    const parsed = Thought.parse("add retry backoff to stripe webhook handler");
    expect(parsed.command).toBeUndefined();
    expect(parsed.tags).toEqual([]);
    expect(parsed.mentions).toEqual([]);
    expect(parsed.text).toBe("add retry backoff to stripe webhook handler");
  });

  it("slugifies and infers clean titles", () => {
    expect(Thought.slugify("Fix: OAuth 2.0 Redirect Loop!!")).toBe("fix-oauth-2-0-redirect-loop");
    expect(Thought.inferTitle("First line title\nSecond line details")).toBe("First line title");
    expect(Thought.tokenize("Fix the flaky OAuth login redirect in prod")).toEqual([
      "fix",
      "flaky",
      "oauth",
      "login",
      "redirect",
      "prod",
    ]);
  });
});
