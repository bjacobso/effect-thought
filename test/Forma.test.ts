import * as path from "node:path";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import * as Forma from "../src/Forma.js";
import * as Harness from "../src/Harness.js";
import * as Multiplexer from "../src/Multiplexer.js";
import * as Orb from "../src/Orb.js";
import * as Thread from "../src/Thread.js";
import * as Triage from "../src/Triage.js";
import * as Tui from "../src/Tui.js";

describe("Forma literate harness.md compiler & hydrator", () => {
  it("extracts executable forma/lisp fences while skipping ignore and non-Forma fences", () => {
    const md = [
      "# Harness",
      "",
      "```forma",
      "(multiplexer local :backend :herdr)",
      "```",
      "",
      "```json",
      '{"ignored": true}',
      "```",
      "",
      "```forma ignore",
      "(orb draft :kind :local)",
      "```",
      "",
      "~~~lisp",
      '(agent claude :command "claude" :prompt-mode :positional)',
      "~~~",
    ].join("\n");

    const blocks = Forma.extractLiterateForma(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.startLine).toBe(4);
    expect(blocks[0]?.content).toContain("multiplexer local");
    expect(blocks[1]?.startLine).toBe(16);
    expect(blocks[1]?.content).toContain("agent claude");
  });

  it("loads, checks, and hydrates examples/harness.md end-to-end into a runnable Harness + TUI", async () => {
    const examplePath = path.resolve(import.meta.dirname, "..", "examples", "harness.md");
    const hydrated = await Effect.runPromise(
      Forma.loadFile(examplePath, { overrideMux: "memory" }).pipe(Effect.provide(Forma.embedded)),
    );

    expect(hydrated.diagnostics).toEqual([]);
    expect(hydrated.document.multiplexers[0]?.backend).toBe("herdr");
    expect(hydrated.document.agents.map((a) => a.name)).toEqual(["claude", "codex", "amp"]);
    expect(hydrated.document.playbooks.map((p) => p.name)).toEqual([
      "feature-orb",
      "debug-triage",
      "quick-ask",
    ]);
    expect(hydrated.promptSpec.extraThreadActions?.map((a) => a.id)).toEqual([
      "run-tests",
      "open-pr",
    ]);

    // Execute the hydrated harness with an in-memory multiplexer & store
    const muxHandle = Multiplexer.makeMemoryMux("herdr-sim");
    const env = Layer.mergeAll(
      Triage.heuristic(),
      Thread.memory(),
      Orb.memory,
      Multiplexer.layer(muxHandle.service),
    );
    const harness = await Effect.runPromise(
      Harness.make(hydrated.harnessConfig).pipe(Effect.provide(env)),
    );

    const outcome = await Effect.runPromise(
      harness.submit("fix flaky oauth login redirect #auth #bug"),
    );
    expect(outcome._tag).toBe("StartedThread");
    if (outcome._tag !== "StartedThread") return;
    expect(outcome.decision.playbook).toBe("debug-triage");
    expect(Object.keys(outcome.run.blocks)).toEqual(
      expect.arrayContaining(["agent", "tests", "logs"]),
    );

    // Trigger the hydrated `(quick-action run-tests :key "t" :send "pnpm test")` inside TUI
    const session = await Effect.runPromise(
      Tui.run(harness, { ...hydrated.promptSpec, theme: { noColor: true } }).pipe(
        Effect.provide(Tui.memory(["\x1b[B", "t", "\x1b", "\x1b"])),
      ),
    );
    expect(session.finalState.statusMessage).toContain(
      "Ran Tests on @fix-flaky-oauth-login-redirect",
    );
    const captured = await Effect.runPromise(harness.captureThread(outcome.thread.id));
    expect(captured.output).toContain("pnpm test");
  });

  it("reports exact harness.md line:col diagnostics for unknown refs and invalid unions", () => {
    const broken = [
      "# Broken Harness",
      "",
      "```forma",
      '(playbook bad "broken"',
      "  :orb missing-orb",
      "  :agent missing-agent",
      "  :mode :bogus",
      "  :panes (pane :agent))",
      "```",
    ].join("\n");

    const result = Forma.compileSource(broken, { file: "harness.md" });
    expect(result.ok).toBe(false);
    const formatted = Forma.formatDiagnostics(result.diagnostics);
    expect(formatted).toContain("harness.md:5:");
    expect(formatted).toContain("Unknown orb reference 'missing-orb'");
    expect(formatted).toContain("harness.md:6:");
    expect(formatted).toContain("Unknown agent reference 'missing-agent'");
    expect(formatted).toContain("harness.md:7:");
    expect(formatted).toContain("mode must be one of :session, :window, :floating, :split");
  });

  it("compiles starterHarnessMarkdown cleanly with zero diagnostics", () => {
    const md = Forma.starterHarnessMarkdown({ backend: "herdr" });
    const result = Forma.compileSource(md, { file: "harness.md" });
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
  });
});
