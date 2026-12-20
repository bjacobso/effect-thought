import * as os from "node:os";
import * as path from "node:path";
import { Effect, Layer } from "effect";
import {
  Agent,
  Harness,
  Multiplexer,
  Orb,
  Playbook,
  RexConfig,
  Thread,
  Triage,
  Tui,
} from "../../dist/index.js";

const args = process.argv.slice(2);
const flagValue = (name) => {
  const idx = args.indexOf(name);
  return idx >= 0 ? args[idx + 1] : undefined;
};
const hasFlag = (name) => args.includes(name);

const storeFile =
  flagValue("--store") ??
  path.join(os.homedir(), ".local", "share", "effect-thought", "threads.json");
const liveRex = hasFlag("--live-rex");

const featureOrb = Playbook.presets.agentWorkspace({
  id: "feature-orb",
  title: "Feature Orb",
  agent: Agent.claude,
  orb: Orb.localSpec(process.cwd()),
  sidecarCommand: ["zsh"],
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

const harnessConfig = {
  name: "Personal Thought Harness",
  playbooks: [featureOrb, debugTriage, quickAsk],
  defaultPlaybook: "feature-orb",
  cliCommand: ["node", path.resolve(import.meta.dirname, "cli.mjs"), "--live-rex"],
  launcher: {
    key: "cmd+shift+space",
    presentation: "floating",
    title: "Capture Thought",
  },
  rexConfig: RexConfig.mode("thought", [
    { key: "t", action: "thought_capture" },
    { key: "escape", action: "mode.pop" },
  ]),
};

const promptSpec = Tui.definePrompt({
  title: "Thought Harness",
  subtitle: liveRex ? "Rex Live Mode" : "In-Memory Rex Preview",
  placeholder: "Start a thought... (/feature-orb, /debug-triage, @thread, #tag)",
  closeOnSubmit: false,
  showLivePreview: true,
});

const runtimeLayer = Layer.mergeAll(
  Triage.heuristic(),
  Thread.jsonFile(storeFile),
  Orb.local(),
  liveRex ? Multiplexer.rex() : Multiplexer.memory(),
  Tui.terminal,
);

const program = Effect.gen(function* () {
  const harness = yield* Harness.make(harnessConfig);

  if (hasFlag("--print-lua")) {
    const config = RexConfig.merge(
      harness.compileRexConfig(),
      Tui.toRexNativeConfig(harness, promptSpec, { key: "cmd+shift+p" }),
    );
    console.log(RexConfig.compile(config));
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
  console.log(`\nCaptured ${session.outcomes.length} thought outcome(s).`);
});

await Effect.runPromise(program.pipe(Effect.provide(runtimeLayer)));
