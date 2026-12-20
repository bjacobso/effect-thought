import { describe, expect, it } from "vitest";
import * as Agent from "../src/Agent.js";
import * as RexConfig from "../src/RexConfig.js";
import * as RexLayout from "../src/RexLayout.js";

describe("RexLayout & RexConfig", () => {
  it("compiles nested RexLayout trees to Lua and API JSON", () => {
    const layout = RexLayout.horizontal(
      0.65,
      RexLayout.agent(Agent.claude, {
        label: "agent",
        prompt: "investigate flaky test",
        cwd: "/Users/dev/app",
      }),
      RexLayout.vertical(
        0.5,
        RexLayout.terminal({ label: "tests", command: ["pnpm", "test"], cwd: "/Users/dev/app" }),
        RexLayout.terminal({ label: "logs", cwd: "/Users/dev/app" }),
      ),
    );

    const lua = RexLayout.toLua(layout);
    expect(lua).toContain("rex.layout.horizontal(0.65,");
    expect(lua).toContain("rex.layout.vertical(0.5,");
    expect(lua).toContain('command = { "claude", "investigate flaky test" }');
    expect(lua).toContain('cwd = "/Users/dev/app"');

    const json = RexLayout.toApiJson(layout);
    expect(json["type"]).toBe("horizontal");
    expect(json["ratio"]).toBe(0.65);
    expect(RexLayout.blocks(layout).map((b) => b.label)).toEqual(["agent", "tests", "logs"]);
  });

  it("compiles a complete Rex init.lua with launcher, modes, hosts, and resume rules", () => {
    const cfg = RexConfig.merge(
      RexConfig.resumeRulesForAgents([
        { ...Agent.claude, resumeRule: { name: "claude", dir: "~/Development" } },
        Agent.amp,
      ]),
      RexConfig.host({
        label: "devbox",
        endpoints: ["ssh://devbox.ts.net"],
        icon: "server",
      }),
      RexConfig.thoughtLauncher({
        key: "cmd+shift+space",
        presentation: "floating",
        title: "Quick Thought",
        command: ["thought-harness", "tui"],
      }),
      RexConfig.thoughtLauncher({
        key: "cmd+shift+p",
        actionName: "thought_palette",
        presentation: "native-palette",
        title: "Palette Thought",
        command: ["thought-harness"],
        playbooks: [{ id: "debug-triage", title: "Debug Triage", icon: "terminal" }],
      }),
      RexConfig.mode(
        "thought",
        [
          { key: "t", action: "thought_capture" },
          { key: "escape", action: "mode.pop" },
        ],
        { exclusive: true },
      ),
    );

    const lua = RexConfig.compile(cfg);
    expect(lua).toContain('rex.set("resume.trust.claude.dir", "~/Development")');
    expect(lua).toContain(
      'rex.set("resume.trust.amp", { command = { "amp", "threads", "continue", rex.match.uuid{ prefix = "T-" } } })',
    );
    expect(lua).toContain('label = "devbox"');
    expect(lua).toContain("rex.session.new_layer{");
    expect(lua).toContain("rex.ui.input{");
    expect(lua).toContain("rex.ui.pick{");
    expect(lua).toContain('rex.mode("thought", { exclusive = true })');
    expect(lua).toContain('rex.bind("thought/t", "thought_capture")');
    expect(lua).toContain('rex.bind("cmd+shift+space", "thought_capture")');
  });
});
