import { Effect, Layer, Stream } from "effect";
import { describe, expect, it } from "vitest";
import * as Agent from "../src/Agent.js";
import * as Harness from "../src/Harness.js";
import * as Multiplexer from "../src/Multiplexer.js";
import * as Orb from "../src/Orb.js";
import * as Playbook from "../src/Playbook.js";
import * as Rex from "../src/Rex.js";
import * as Thread from "../src/Thread.js";
import * as Triage from "../src/Triage.js";

describe("Multiplexer pluggable abstraction", () => {
  it("runs the exact same Harness & Playbooks on a custom multiplexer (e.g. Herdr / Zellij / custom)", async () => {
    const calls: string[] = [];
    const panes = new Map<string, string[]>();

    const customMux: Multiplexer.MultiplexerShape = {
      backend: "herdr-mock",
      capabilities: {
        floatingLayers: false,
        remoteHosts: true,
        eventStream: false,
        configReload: true,
        agentReporting: true,
      },
      whoami: () =>
        Effect.succeed({ backend: "herdr-mock", workspaceId: "ws_1", paneId: "pane_root" }),
      listWorkspaces: () => Effect.succeed([]),
      inspectWorkspace: () => Effect.succeed(undefined),
      createWorkspace: (opts) =>
        Effect.sync(() => {
          calls.push(`createWorkspace:${opts.name}`);
          panes.set("pane_1", []);
          return {
            id: "ws_1",
            name: opts.name,
            activeTabId: "tab_1",
            tabs: [
              {
                id: "tab_1",
                workspaceId: "ws_1",
                title: opts.name,
                focusedPaneId: "pane_1",
                paneIds: ["pane_1"],
              },
            ],
            panes: [{ id: "pane_1", workspaceId: "ws_1", tabId: "tab_1" }],
          };
        }),
      closeWorkspace: () => Effect.void,
      createTab: (opts) =>
        Effect.sync(() => {
          calls.push(`createTab:${opts.title}`);
          panes.set("pane_agent", []);
          panes.set("pane_sidecar", []);
          return {
            id: "tab_1",
            workspaceId: "ws_1",
            title: opts.title,
            focusedPaneId: "pane_agent",
            paneIds: ["pane_agent", "pane_sidecar"],
          };
        }),
      splitPane: (opts) =>
        Effect.sync(() => {
          calls.push(`splitPane:${opts.direction}`);
          panes.set("pane_split", []);
          return { id: "pane_split", workspaceId: "ws_1", tabId: "tab_1" };
        }),
      createOverlay: (opts) =>
        Effect.sync(() => {
          calls.push(`createOverlay:${opts.title ?? ""}`);
          panes.set("pane_overlay", []);
          return { id: "pane_overlay", workspaceId: "ws_1", tabId: "tab_overlay" };
        }),
      focus: (target) =>
        Effect.sync(() => {
          calls.push(`focus:${target}`);
        }),
      zoom: () => Effect.void,
      send: (paneId, text) =>
        Effect.sync(() => {
          calls.push(`send:${paneId}:${text}`);
          const buf = panes.get(paneId) ?? [];
          buf.push(text);
          panes.set(paneId, buf);
        }),
      sendKey: () => Effect.void,
      capture: (paneId) => Effect.sync(() => (panes.get(paneId) ?? []).join("\n")),
      events: () => Stream.empty,
    };

    const env = Layer.mergeAll(
      Triage.heuristic(),
      Thread.memory(),
      Orb.memory,
      Multiplexer.custom(customMux),
    );

    const harness = await Effect.runPromise(
      Harness.make({
        name: "Herdr Harness",
        playbooks: [
          Playbook.presets.agentWorkspace({ id: "feature-orb", agent: Agent.claude }),
          Playbook.presets.quickAsk({ id: "quick-ask", agent: Agent.amp }),
        ],
      }).pipe(Effect.provide(env)),
    );

    expect(harness.backend).toBe("herdr-mock");

    const started = await Effect.runPromise(
      harness.submit("implement herdr adapter #mux", { cwd: "/repo" }),
    );
    expect(started._tag).toBe("StartedThread");
    if (started._tag !== "StartedThread") return;

    expect(started.thread.mux).toEqual({
      backend: "herdr-mock",
      workspaceId: "ws_1",
      tabId: "tab_1",
      paneId: "pane_agent",
    });

    await Effect.runPromise(harness.sendToThread(started.thread.id, "pnpm test"));
    const captured = await Effect.runPromise(harness.captureThread(started.thread.id));
    expect(captured.output).toContain("pnpm test");
    expect(calls).toEqual([
      "createTab:implement-herdr-adapter",
      "focus:pane_agent",
      "send:pane_agent:pnpm test",
    ]);
  });

  it("lifts an existing Rex.Rex service layer into Multiplexer via fromRexService", async () => {
    const rexHandle = Rex.makeMemoryRex();
    const muxLayer = Multiplexer.fromRexService.pipe(Layer.provide(Rex.layer(rexHandle.service)));
    const env = Layer.mergeAll(Triage.heuristic(), Thread.memory(), Orb.memory, muxLayer);

    const harness = await Effect.runPromise(
      Harness.make({
        name: "Rex Lifted Harness",
        playbooks: [Playbook.presets.quickAsk({ id: "quick-ask", agent: Agent.amp })],
      }).pipe(Effect.provide(env)),
    );

    expect(harness.backend).toBe("rex");
    const outcome = await Effect.runPromise(harness.submit("/quick-ask why is this slow?"));
    expect(outcome._tag).toBe("StartedThread");
    if (outcome._tag === "StartedThread") {
      expect(outcome.thread.mux?.backend).toBe("rex");
      expect(outcome.thread.mux?.paneId).toBeDefined();
    }
  });
});
