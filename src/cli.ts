#!/usr/bin/env node
import * as os from "node:os";
import * as path from "node:path";
import { Effect, Layer } from "effect";
import * as Agent from "./Agent.js";
import * as Harness from "./Harness.js";
import * as Orb from "./Orb.js";
import * as Playbook from "./Playbook.js";
import * as Rex from "./Rex.js";
import * as RexConfig from "./RexConfig.js";
import * as RexLayout from "./RexLayout.js";
import * as Thread from "./Thread.js";
import * as Triage from "./Triage.js";
import * as Tui from "./Tui.js";

const argv = process.argv.slice(2);
const hasFlag = (flag: string): boolean => argv.includes(flag);
const flagValue = (flag: string): string | undefined => {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
};

const HELP = `effect-thought — Quick Thought Capture, Threads Overview & Rex Playbook TUI

Usage:
  thought [options]

Options:
  --demo                 Seed sample threads if empty so you can explore the dashboard immediately
  --live-rex             Force live Rex CLI backend (default: auto-detect Rex server)
  --memory               Force in-memory Rex simulator (no side effects on Rex)
  --store <path>         Path to JSON thread store (default: ~/.local/share/effect-thought/threads.json)
  --open-rex             Open this TUI in a new Rex floating layer (or tab) right now
  --submit <text>        Submit a single thought non-interactively and print JSON outcome
  --playbook <id>        Optional playbook prefix when using --submit
  --print-lua            Print generated Rex init.lua configuration to stdout
  --install-rex          Write generated Rex config to ~/.config/rex/init.lua and run rex config check
  --reload               Reload Rex config after --install-rex
  -h, --help             Show this help message

Dashboard Shortcuts:
  Prompt mode:   Type thought · Enter triage · Tab autocomplete / switch to Threads · ↓ jump to Threads
  Threads mode:  ↑/↓ select · Enter focus in Rex · . or Space quick actions menu · n new prompt
  Quick keys:    [f] Focus  [a] Attach  [k] Fork  [p] Peek  [t] Run tests  [d] Done  [x] Archive
`;

if (hasFlag("-h") || hasFlag("--help")) {
  console.log(HELP);
  process.exit(0);
}

const detectLiveRex = async (): Promise<boolean> => {
  if (hasFlag("--memory")) return false;
  if (hasFlag("--live-rex")) return true;
  const cli = Rex.makeCliRex({ timeoutMs: 1_500 });
  const ok = await Effect.runPromise(
    cli.whoami().pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    ),
  );
  return ok;
};

const runCli = async () => {
  const liveRex = await detectLiveRex();
  const demoMode = hasFlag("--demo");
  const storePath =
    flagValue("--store") ??
    path.join(os.homedir(), ".local", "share", "effect-thought", "threads.json");

  const selfBin = process.argv[1] ? [process.execPath, process.argv[1]] : ["thought"];

  if (hasFlag("--open-rex")) {
    const cli = Rex.makeCliRex();
    const layout = RexLayout.terminal({
      label: "thought-tui",
      command: [...selfBin, ...(demoMode ? ["--demo"] : []), "--live-rex"],
      shell: "none",
      cwd: process.cwd(),
      keepOpen: false,
    });
    await Effect.runPromise(
      cli
        .newLayer({ title: "Thought Harness", layout })
        .pipe(Effect.catch(() => cli.newWindow({ title: "Thought Harness", layout }))),
    );
    return;
  }

  const featureOrb = Playbook.presets.agentWorkspace({
    id: "feature-orb",
    title: "Feature Orb",
    agent: Agent.claude,
    orb: Orb.localSpec(process.cwd()),
    sidecarCommand: [process.env["SHELL"] ?? "/bin/zsh"],
  });

  const debugTriage = Playbook.presets.debugTriage({
    id: "debug-triage",
    agent: Agent.codex,
    orb: Orb.localSpec(process.cwd()),
  });

  const quickAsk = Playbook.presets.quickAsk({
    id: "quick-ask",
    agent: Agent.amp,
  });

  const harnessConfig: Harness.HarnessConfig = {
    name: "Thought Harness",
    playbooks: [featureOrb, debugTriage, quickAsk],
    defaultPlaybook: "feature-orb",
    cliCommand: [...selfBin, "--live-rex"],
    launcher: {
      key: "cmd+shift+space",
      presentation: "floating",
      title: "Thought Harness",
    },
    rexConfig: RexConfig.mode("thought", [
      { key: "t", action: "thought_capture" },
      { key: "escape", action: "mode.pop" },
    ]),
  };

  const runTestsAction = Tui.threadAction({
    id: "run-tests",
    key: "t",
    label: "Tests",
    description: "Send `pnpm test` to this thread's Rex pane",
    run: ({ thread, harness }) =>
      Effect.map(harness.sendToThread(thread.id, "pnpm test", { enter: true }), () => ({
        _tag: "Notice" as const,
        message: `Sent \`pnpm test\` to @${thread.slug}`,
      })),
  });

  const promptSpec = Tui.definePrompt({
    title: "Thought Harness",
    subtitle: liveRex ? "Rex Live" : demoMode ? "Demo Preview" : "Local Preview",
    placeholder: "Start a new thought... (/feature-orb, /debug-triage, @thread, #tag)",
    closeOnSubmit: false,
    showLivePreview: true,
    showThreadList: true,
    maxVisibleThreads: 6,
    extraThreadActions: [runTestsAction],
  });

  const runtimeLayer = Layer.mergeAll(
    Triage.heuristic(),
    demoMode && !flagValue("--store") ? Thread.memory() : Thread.jsonFile(storePath),
    Orb.local(),
    liveRex ? Rex.cli() : Rex.memory(),
    Tui.terminal,
  );

  const program = Effect.gen(function* () {
    const harness = yield* Harness.make(harnessConfig);

    if (demoMode) {
      const existing = yield* harness.threads();
      if (existing.length === 0) {
        yield* harness.submit("fix flaky oauth login redirect #auth #bug", {
          cwd: process.cwd(),
          origin: "cli",
        });
        yield* harness.submit("/feature-orb add stripe webhook retry backoff #billing", {
          cwd: process.cwd(),
          origin: "cli",
        });
        yield* harness.submit("/quick-ask explain effect layers vs managed runtime #effect", {
          cwd: process.cwd(),
          origin: "cli",
        });
        yield* harness.submit("/defer audit dashboard p95 latency #perf", {
          cwd: process.cwd(),
          origin: "cli",
        });
      }
    }

    if (hasFlag("--print-lua")) {
      const config = RexConfig.merge(
        harness.compileRexConfig(),
        Tui.toRexNativeConfig(harness, promptSpec, { key: "cmd+shift+p" }),
      );
      console.log(RexConfig.compile(config));
      return;
    }

    if (hasFlag("--install-rex")) {
      const installed = yield* harness.installRexConfig({
        reload: hasFlag("--reload"),
        check: true,
        overrides: Tui.toRexNativeConfig(harness, promptSpec, { key: "cmd+shift+p" }),
      });
      console.log(
        `Wrote Rex config to ${installed.path} (checked: ${installed.checked ? "ok" : "failed"})`,
      );
      return;
    }

    const submitText = flagValue("--submit");
    if (submitText) {
      const playbookFlag = flagValue("--playbook");
      const raw =
        playbookFlag && !submitText.trim().startsWith("/")
          ? `/${playbookFlag} ${submitText}`
          : submitText;
      const outcome = yield* harness.submit(raw, { cwd: process.cwd(), origin: "cli" });
      console.log(JSON.stringify(outcome, null, 2));
      return;
    }

    const session = yield* Tui.run(harness, promptSpec);
    if (session.outcomes.length > 0) {
      console.log(`\nCompleted ${session.outcomes.length} thought action(s).`);
    }
  });

  await Effect.runPromise(program.pipe(Effect.provide(runtimeLayer)));
};

runCli().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
