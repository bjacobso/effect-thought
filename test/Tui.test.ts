import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import * as Agent from "../src/Agent.js";
import * as Harness from "../src/Harness.js";
import * as Orb from "../src/Orb.js";
import * as Playbook from "../src/Playbook.js";
import * as Rex from "../src/Rex.js";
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
    Effect.provide(Layer.mergeAll(Triage.heuristic(), Thread.memory(), Orb.memory, Rex.memory())),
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
});
