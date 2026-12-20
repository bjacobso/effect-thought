import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import * as Agent from "../src/Agent.js";
import * as Harness from "../src/Harness.js";
import * as Multiplexer from "../src/Multiplexer.js";
import * as Orb from "../src/Orb.js";
import * as Playbook from "../src/Playbook.js";
import * as RexConfig from "../src/RexConfig.js";
import * as Thread from "../src/Thread.js";
import * as Triage from "../src/Triage.js";

const makeTestHarness = (
  extraPlaybooks: readonly Playbook.Playbook[] = [],
  options: { readonly triager?: Triage.TriagerShape } = {},
) => {
  const muxHandle = Multiplexer.makeMemoryMux("rex");
  const baseLayer = Layer.mergeAll(
    options.triager ? Triage.layer(options.triager) : Triage.heuristic(),
    Thread.memory(),
    Orb.memory,
    Multiplexer.layer(muxHandle.service),
  );

  const playbooks: [Playbook.Playbook, ...Playbook.Playbook[]] = [
    Playbook.presets.agentWorkspace({ id: "feature-orb", agent: Agent.claude }),
    Playbook.presets.debugTriage({ id: "debug-triage", agent: Agent.codex }),
    Playbook.presets.quickAsk({ id: "quick-ask", agent: Agent.amp }),
    ...extraPlaybooks,
  ];

  const harnessEff = Harness.make({
    name: "Personal Meta Harness",
    playbooks,
    defaultPlaybook: "feature-orb",
    cliCommand: ["node", "cli.mjs"],
  }).pipe(Effect.provide(baseLayer));

  return { harnessEff, muxHandle };
};

describe("Harness end-to-end lifecycle", () => {
  it("starts a new thread + orb + Rex layout, then routes a follow-up thought into it", async () => {
    const { harnessEff, muxHandle } = makeTestHarness();
    const harness = await Effect.runPromise(harnessEff);

    // 1. Capture an initial bug thought -> heuristic picks debug-triage playbook
    const first = await Effect.runPromise(
      harness.submit("fix flaky oauth login redirect #auth #bug", { cwd: "/repo/api" }),
    );
    expect(first._tag).toBe("StartedThread");
    if (first._tag !== "StartedThread") return;

    expect(first.decision.playbook).toBe("debug-triage");
    expect(first.thread.slug).toBe("fix-flaky-oauth-login-redirect");
    expect(first.thread.rex.windowId).toBeDefined();
    expect(first.thread.rex.blockId).toBeDefined();
    expect(first.run.blocks["agent"]).toBeDefined();
    expect(first.run.blocks["tests"]).toBeDefined();
    expect(first.run.blocks["logs"]).toBeDefined();

    // 2. Follow-up thought with matching keywords + tag routes to the existing thread
    const second = await Effect.runPromise(
      harness.submit("check oauth redirect cookie expiry #auth", { cwd: "/repo/api" }),
    );
    expect(second._tag).toBe("RoutedToThread");
    if (second._tag !== "RoutedToThread") return;

    expect(second.thread.id).toBe(first.thread.id);
    const agentBlockId = first.thread.rex.blockId!;
    const captured = await Effect.runPromise(muxHandle.service.capture(agentBlockId));
    expect(captured).toContain("check oauth redirect cookie expiry");
  });

  it("asks for clarification on ambiguous matches and executes the resolved choice", async () => {
    const { harnessEff } = makeTestHarness();
    const harness = await Effect.runPromise(harnessEff);

    const t1 = await Effect.runPromise(
      harness.submit("/new billing webhook retry handler #billing"),
    );
    const t2 = await Effect.runPromise(
      harness.submit("/new billing webhook signature check #billing"),
    );
    expect(t1._tag).toBe("StartedThread");
    expect(t2._tag).toBe("StartedThread");

    const ambiguous = await Effect.runPromise(harness.submit("billing webhook #billing"));
    expect(ambiguous._tag).toBe("NeedsClarification");
    if (ambiguous._tag !== "NeedsClarification") return;

    expect(ambiguous.decision.options.length).toBeGreaterThanOrEqual(3);
    const resolved = await Effect.runPromise(
      harness.resolve(ambiguous.thought, ambiguous.decision.options[0]!.decision),
    );
    expect(resolved._tag).toBe("RoutedToThread");
  });

  it("supports /fork, /defer, custom EffectStep playbooks, and Rex config generation", async () => {
    const customHookCalls: string[] = [];
    const customPlaybook = Playbook.define({
      id: "release-prep",
      title: "Release Prep",
      description: "Custom playbook demonstrating arbitrary Effect steps",
      triggers: { commands: ["release"], tags: ["release"] },
      steps: [
        Playbook.effectStep("notify-release", (ctx) =>
          Effect.sync(() => {
            customHookCalls.push(`${ctx.thread.slug}:${ctx.thought.text}`);
          }),
        ),
      ],
    });

    const { harnessEff } = makeTestHarness([customPlaybook]);
    const harness = await Effect.runPromise(harnessEff);

    const rel = await Effect.runPromise(harness.submit("/release cut v0.2.0 changelog"));
    expect(rel._tag).toBe("StartedThread");
    expect(customHookCalls).toEqual(["cut-v0-2-0-changelog:cut v0.2.0 changelog"]);

    const forked = await Effect.runPromise(
      harness.submit("/fork @cut-v0-2-0-changelog backport fix to v0.1"),
    );
    expect(forked._tag).toBe("ForkedThread");
    if (forked._tag === "ForkedThread" && rel._tag === "StartedThread") {
      expect(forked.thread.parentThreadId).toBe(rel.thread.id);
    }

    const deferred = await Effect.runPromise(harness.submit("/defer revisit metrics dashboard"));
    expect(deferred._tag).toBe("Deferred");
    if (deferred._tag === "Deferred") {
      expect(deferred.thread.slug).toBe("inbox");
    }

    const lua = RexConfig.compile(harness.compileRexConfig());
    expect(lua).toContain('name = "thought_capture"');
    expect(lua).toContain('name = "thought_playbook_release_prep"');
  });

  it("persists threads cleanly with Thread.jsonFile", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "effect-thought-"));
    const storePath = path.join(dir, "threads.json");
    try {
      const storeLayer = Thread.jsonFile(storePath);
      const env = Layer.mergeAll(Triage.heuristic(), storeLayer, Orb.memory, Multiplexer.memory());
      const harness = await Effect.runPromise(
        Harness.make({
          name: "File Harness",
          playbooks: [Playbook.presets.quickAsk()],
        }).pipe(Effect.provide(env)),
      );

      await Effect.runPromise(harness.submit("explain effect layers vs services"));
      const loaded = await Effect.runPromise(harness.threads());
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.slug).toBe("explain-effect-layers-vs-services");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
