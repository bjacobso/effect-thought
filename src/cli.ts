#!/usr/bin/env node
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Effect, Layer } from "effect";
import * as Agent from "./Agent.js";
import * as Forma from "./Forma.js";
import * as Harness from "./Harness.js";
import * as Multiplexer from "./Multiplexer.js";
import * as Orb from "./Orb.js";
import * as Playbook from "./Playbook.js";
import * as Rex from "./Rex.js";
import * as RexConfig from "./RexConfig.js";
import * as RexLayout from "./RexLayout.js";
import * as Thread from "./Thread.js";
import * as Triage from "./Triage.js";
import * as Tui from "./Tui.js";

type MuxBackendChoice = "rex" | "herdr" | "tmux" | "memory";

const argv = process.argv.slice(2);
const hasFlag = (flag: string): boolean => argv.includes(flag);
const flagValue = (...flags: readonly string[]): string | undefined => {
  for (const flag of flags) {
    const idx = argv.indexOf(flag);
    if (idx >= 0) {
      const next = argv[idx + 1];
      if (next && !next.startsWith("-")) return next;
    }
  }
  return undefined;
};

const HELP = `effect-thought — Quick Thought Capture, Threads Overview & Literate Forma Harness TUI

Usage:
  thought [options]

Config (Literate Forma Markdown):
  -c, --config <path>         Load a literate Forma harness.md (auto-discovers ./harness.md, ./HARNESS.md)
  --init [path]               Scaffold a starter literate harness.md (default: ./harness.md)
  --check [path]              Check harness.md with exact file:line:col diagnostics and exit

Runtime Options:
  --demo                      Seed sample threads if empty so you can explore the dashboard immediately
  --mux <auto|rex|herdr|tmux|memory>
                              Override terminal multiplexer backend (default: config or auto-detect)
  --live-rex                  Shortcut for --mux rex
  --herdr                     Shortcut for --mux herdr
  --tmux                      Shortcut for --mux tmux
  --memory                    Shortcut for --mux memory (in-memory simulator)
  --store <path>              Path to JSON thread store (default: ~/.local/share/effect-thought/threads.json)
  --open-mux, --open-rex      Open this TUI inside the active multiplexer (floating layer / tab)
  --submit <text>             Submit a single thought non-interactively and print JSON outcome
  --playbook <id>             Optional playbook prefix when using --submit
  --print-lua                 Print generated Rex init.lua configuration to stdout
  --install-rex               Write generated Rex config to ~/.config/rex/init.lua and run rex config check
  --reload                    Reload Rex config after --install-rex
  -h, --help                  Show this help message

Dashboard Shortcuts:
  Prompt mode:   Type thought · Enter triage · Tab autocomplete / switch to Threads · ↓ jump to Threads
  Threads mode:  ↑/↓ select · Enter focus pane · . or Space quick actions menu · n new prompt
  Quick keys:    [f] Focus  [a] Attach  [k] Fork  [p] Peek  [t] Run tests  [d] Done  [x] Archive
`;

if (hasFlag("-h") || hasFlag("--help")) {
  console.log(HELP);
  process.exit(0);
}

const probe = (mux: Multiplexer.MultiplexerShape): Promise<boolean> =>
  Effect.runPromise(
    mux.whoami().pipe(
      Effect.as(true),
      Effect.catch(() => Effect.succeed(false)),
    ),
  );

const explicitBackendOverride = (): MuxBackendChoice | undefined => {
  const explicit = flagValue("--mux")?.toLowerCase();
  if (explicit === "rex" || explicit === "herdr" || explicit === "tmux" || explicit === "memory") {
    return explicit;
  }
  if (hasFlag("--memory")) return "memory";
  if (hasFlag("--herdr")) return "herdr";
  if (hasFlag("--tmux")) return "tmux";
  if (hasFlag("--live-rex")) return "rex";
  return undefined;
};

const detectBackend = async (): Promise<MuxBackendChoice> => {
  if (process.env["REX_BLOCK"]) {
    if (await probe(Multiplexer.fromRex(Rex.makeCliRex({ timeoutMs: 1_500 })))) return "rex";
  }
  if (await probe(Multiplexer.makeHerdrMux({ timeoutMs: 1_500 }))) return "herdr";
  if (await probe(Multiplexer.fromRex(Rex.makeCliRex({ timeoutMs: 1_500 })))) return "rex";
  if (process.env["TMUX"] && (await probe(Multiplexer.makeTmuxMux({ timeoutMs: 1_500 })))) {
    return "tmux";
  }
  return "memory";
};

const muxLayerFor = (backend: MuxBackendChoice) => {
  switch (backend) {
    case "rex":
      return Multiplexer.rex();
    case "herdr":
      return Multiplexer.herdr();
    case "tmux":
      return Multiplexer.tmux();
    case "memory":
      return Multiplexer.memory();
  }
};

const muxShapeFor = (backend: MuxBackendChoice): Multiplexer.MultiplexerShape => {
  switch (backend) {
    case "rex":
      return Multiplexer.fromRex(Rex.makeCliRex());
    case "herdr":
      return Multiplexer.makeHerdrMux();
    case "tmux":
      return Multiplexer.makeTmuxMux();
    case "memory":
      return Multiplexer.makeMemoryMux().service;
  }
};

const backendLabel = (backend: MuxBackendChoice, demoMode: boolean): string => {
  switch (backend) {
    case "rex":
      return "Rex Live";
    case "herdr":
      return "Herdr Live";
    case "tmux":
      return "tmux Live";
    case "memory":
      return demoMode ? "Demo Preview" : "Local Preview";
  }
};

const runCli = async () => {
  const selfBin = process.argv[1] ? [process.execPath, process.argv[1]] : ["thought"];

  // 1. Scaffold a starter literate harness.md
  if (hasFlag("--init")) {
    const targetPath = path.resolve(flagValue("--init") ?? "harness.md");
    const backend = explicitBackendOverride() ?? (await detectBackend());
    const content = Forma.starterHarnessMarkdown({
      backend: backend === "memory" ? "herdr" : backend,
    });
    await fs.writeFile(targetPath, content, "utf8");
    console.log(`Created literate Forma harness config at ${targetPath}`);
    return;
  }

  // 2. Check a literate harness.md and report exact file:line:col diagnostics
  if (hasFlag("--check")) {
    const checkPath =
      flagValue("--check", "--config", "-c") ?? (await Effect.runPromise(Forma.discoverConfig()));
    if (!checkPath) {
      console.error("No harness.md found. Pass a path or run `thought --init`.");
      process.exit(1);
    }
    const resolved = path.resolve(checkPath);
    const source = await fs.readFile(resolved, "utf8");
    const result = Forma.compileSource(source, { file: resolved });
    if (result.diagnostics.length > 0) {
      console.error(Forma.formatDiagnostics(result.diagnostics));
    }
    if (!result.ok) {
      process.exit(1);
    }
    const d = result.document;
    console.log(
      `✓ ${path.basename(resolved)} ok (${d.multiplexers.length} mux, ${d.agents.length} agents, ${d.orbs.length} orbs, ${d.playbooks.length} playbooks, ${d.quickActions.length} quick actions, ${d.harnesses.length} harness)`,
    );
    return;
  }

  const demoMode = hasFlag("--demo");
  const configPath =
    flagValue("--config", "-c") ?? (await Effect.runPromise(Forma.discoverConfig()));
  const storePath =
    flagValue("--store") ??
    path.join(os.homedir(), ".local", "share", "effect-thought", "threads.json");

  const overrideBackend = explicitBackendOverride();

  let harnessConfig: Harness.HarnessConfig;
  let promptSpec: Tui.PromptTuiSpec;
  let backend: MuxBackendChoice;
  let muxLayer: Layer.Layer<Multiplexer.Multiplexer>;
  let orbLayer: Layer.Layer<Orb.OrbProvider>;

  if (configPath) {
    const hydrated = await Effect.runPromise(
      Forma.loadFile(configPath, {
        cliCommand: [...selfBin, "--config", path.resolve(configPath)],
        ...(overrideBackend !== undefined ? { overrideMux: overrideBackend } : {}),
      }).pipe(Effect.provide(Forma.embedded)),
    );
    backend = overrideBackend ?? hydrated.muxBackend;
    // If harness.md requests a live backend that isn't running during --demo, keep memory preview when explicitly requested
    const effectiveBackend: MuxBackendChoice =
      demoMode && !overrideBackend && !(await probe(muxShapeFor(backend))) ? "memory" : backend;
    backend = effectiveBackend;
    muxLayer = effectiveBackend === hydrated.muxBackend ? hydrated.muxLayer : muxLayerFor(backend);
    orbLayer = hydrated.orbLayer;
    harnessConfig = hydrated.harnessConfig;
    promptSpec = {
      ...hydrated.promptSpec,
      subtitle:
        hydrated.promptSpec.subtitle ??
        `${path.basename(configPath)} · ${backendLabel(backend, demoMode)}`,
    };
  } else {
    backend = overrideBackend ?? (await detectBackend());
    muxLayer = muxLayerFor(backend);
    orbLayer = Orb.local();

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

    harnessConfig = {
      name: "Thought Harness",
      playbooks: [featureOrb, debugTriage, quickAsk],
      defaultPlaybook: "feature-orb",
      cliCommand: [...selfBin, "--mux", backend === "memory" ? "rex" : backend],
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
      description: "Send `pnpm test` to this thread's pane",
      run: ({ thread, harness }) =>
        Effect.map(harness.sendToThread(thread.id, "pnpm test", { enter: true }), () => ({
          _tag: "Notice" as const,
          message: `Sent \`pnpm test\` to @${thread.slug}`,
        })),
    });

    promptSpec = Tui.definePrompt({
      title: "Thought Harness",
      subtitle: backendLabel(backend, demoMode),
      placeholder: "Start a new thought... (/feature-orb, /debug-triage, @thread, #tag)",
      closeOnSubmit: false,
      showLivePreview: true,
      showThreadList: true,
      maxVisibleThreads: 6,
      extraThreadActions: [runTestsAction],
    });
  }

  if (hasFlag("--open-mux") || hasFlag("--open-rex")) {
    const targetBackend: MuxBackendChoice =
      hasFlag("--open-rex") && !flagValue("--mux") ? "rex" : backend === "memory" ? "rex" : backend;
    const mux = muxShapeFor(targetBackend);
    const layout = RexLayout.terminal({
      label: "thought-tui",
      command: [
        ...selfBin,
        ...(configPath ? ["--config", path.resolve(configPath)] : []),
        ...(demoMode ? ["--demo"] : []),
        "--mux",
        targetBackend,
      ],
      shell: "none",
      cwd: process.cwd(),
      keepOpen: false,
    });
    await Effect.runPromise(
      mux
        .createOverlay({ title: promptSpec.title, layout })
        .pipe(Effect.catch(() => mux.createTab({ title: promptSpec.title, layout }))),
    );
    return;
  }

  const runtimeLayer = Layer.mergeAll(
    Triage.heuristic(),
    demoMode && !flagValue("--store") ? Thread.memory() : Thread.jsonFile(storePath),
    orbLayer,
    muxLayer,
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
