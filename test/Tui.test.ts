import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import * as Agent from "../src/Agent.js";
import * as Harness from "../src/Harness.js";
import * as Multiplexer from "../src/Multiplexer.js";
import * as Orb from "../src/Orb.js";
import * as Playbook from "../src/Playbook.js";
import * as Thread from "../src/Thread.js";
import * as Triage from "../src/Triage.js";
import * as Tui from "../src/Tui.js";

const buildHarness = () =>
  Harness.make({
    name: "Thought TUI Test",
    playbooks: [
      Playbook.presets.agentWorkspace({ id: "feature-orb", agent: Agent.claude }),
      Playbook.presets.debugTriage({ id: "debug-triage", agent: Agent.codex }),
      Playbook.presets.quickAsk({ id: "quick-ask", agent: Agent.amp }),
    ],
  }).pipe(
    Effect.provide(
      Layer.mergeAll(Triage.heuristic(), Thread.memory(), Orb.memory, Multiplexer.memory()),
    ),
  );

describe("Tui builder & headless MVU engine", () => {
  it("supports slash-command autocomplete, live triage preview, and thought submission", async () => {
    const harness = await Effect.runPromise(buildHarness());
    const spec = Tui.definePrompt({
      title: "Quick Thought",
      subtitle: "Meta-Agent Harness",
      theme: { noColor: true },
      closeOnSubmit: true,
      widgets: {
        header: () => ["Custom Workspace: personal"],
      },
    });

    const result = await Effect.runPromise(
      Tui.run(harness, spec).pipe(Effect.provide(Tui.memory(["/deb", "\t", "fix auth crash\r"]))),
    );

    expect(result.outcomes).toHaveLength(1);
    const outcome = result.outcomes[0]!;
    expect(outcome._tag).toBe("StartedThread");
    if (outcome._tag === "StartedThread") {
      expect(outcome.decision.playbook).toBe("debug-triage");
      expect(outcome.thread.slug).toBe("fix-auth-crash");
    }
    expect(result.finalState.exited).toBe(true);
    expect(result.frames.some((f) => f.includes("Custom Workspace: personal"))).toBe(true);
    expect(result.frames.some((f) => f.includes("New Thread"))).toBe(true);
  });

  it("switches to clarify mode on ambiguity and resolves via numeric shortcut", async () => {
    const harness = await Effect.runPromise(buildHarness());
    await Effect.runPromise(harness.submit("/new payments webhook retry #payments"));
    await Effect.runPromise(harness.submit("/new payments webhook verification #payments"));

    const spec = Tui.definePrompt({
      title: "Quick Thought",
      theme: { noColor: true },
      closeOnSubmit: true,
    });

    const result = await Effect.runPromise(
      Tui.run(harness, spec).pipe(
        Effect.provide(Tui.memory(["payments webhook #payments\r", "1"])),
      ),
    );

    expect(result.outcomes.map((o) => o._tag)).toEqual(["NeedsClarification", "RoutedToThread"]);
    expect(result.frames.some((f) => f.includes("Multiple active threads match"))).toBe(true);
  });

  it("navigates between Capture, Threads, and Playbooks tabs", async () => {
    const harness = await Effect.runPromise(buildHarness());
    await Effect.runPromise(harness.submit("build search index #search"));

    const spec = Tui.definePrompt({
      title: "Quick Thought",
      theme: { noColor: true },
      closeOnSubmit: false,
    });

    const result = await Effect.runPromise(
      Tui.run(harness, spec).pipe(
        Effect.provide(Tui.memory(["\t", "\t", "\r", "explain effect fibers\r", "\x1b"])),
      ),
    );

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]?._tag).toBe("StartedThread");
    expect(result.finalState.exited).toBe(true);
  });

  it("shows unified Prompt + Threads Overview and executes built-in and custom quick actions", async () => {
    const harness = await Effect.runPromise(buildHarness());
    const started = await Effect.runPromise(
      harness.submit("fix flaky oauth login redirect #auth #bug"),
    );
    expect(started._tag).toBe("StartedThread");
    if (started._tag !== "StartedThread") return;

    await Effect.runPromise(
      harness.sendToThread(started.thread.id, "FAIL test/oauth.test.ts: expected 302"),
    );

    const customActionLog: string[] = [];
    const customPing = Tui.threadAction({
      id: "ping",
      key: "z",
      label: "Ping",
      description: "Custom per-thread quick action",
      run: ({ thread }) =>
        Effect.sync(() => {
          customActionLog.push(thread.slug);
          return { _tag: "Notice" as const, message: `Pinged @${thread.slug}` };
        }),
    });

    const spec = Tui.definePrompt({
      title: "Thought Dashboard",
      theme: { noColor: true },
      closeOnSubmit: false,
      extraThreadActions: [customPing],
    });

    // 1. Initial frame already renders both NEW PROMPT and THREADS OVERVIEW
    // 2. Down arrow jumps into Threads Overview -> 'p' peeks terminal output -> Esc closes peek
    // 3. '.' opens Quick Actions Palette -> 'z' triggers custom Ping action
    // 4. 'a' triggers Attach (prefills @slug into New Prompt) -> Esc quits
    const result = await Effect.runPromise(
      Tui.run(harness, spec).pipe(
        Effect.provide(Tui.memory(["\x1b[B", "p", "\x1b", ".", "z", "a", "\x1b"])),
      ),
    );

    expect(result.frames[0]).toContain("NEW PROMPT");
    expect(result.frames[0]).toContain("THREADS OVERVIEW");
    expect(result.frames.some((f) => f.includes("PEEK @fix-flaky-oauth-login-redirect"))).toBe(
      true,
    );
    expect(result.frames.some((f) => f.includes("FAIL test/oauth.test.ts: expected 302"))).toBe(
      true,
    );
    expect(
      result.frames.some((f) => f.includes("QUICK ACTIONS for @fix-flaky-oauth-login-redirect")),
    ).toBe(true);
    expect(customActionLog).toEqual(["fix-flaky-oauth-login-redirect"]);
    expect(result.finalState.input).toBe("@fix-flaky-oauth-login-redirect ");
    expect(result.finalState.exited).toBe(true);
  });

  it("archives a thread directly from Threads Overview via the [x] quick action", async () => {
    const harness = await Effect.runPromise(buildHarness());
    await Effect.runPromise(harness.submit("temporary spike investigation #spike"));

    const spec = Tui.definePrompt({
      title: "Thought Dashboard",
      theme: { noColor: true },
      closeOnSubmit: false,
    });

    const result = await Effect.runPromise(
      Tui.run(harness, spec).pipe(Effect.provide(Tui.memory(["\t", "x", "\x1b", "\x1b"]))),
    );

    expect(result.finalState.threads).toHaveLength(0);
    expect(result.finalState.statusMessage).toContain("Archived @temporary-spike-investigation");
  });
});
