# effect-thought

Effect-native meta-agent harness for **quick thought capture -> triage -> threads/orbs -> Rex playbooks -> custom prompt-input TUIs**.

Inspired by the **Amp Orbs** model (isolated execution environments + persistent threads + triage + autonomous agents), abstracted into composable [Effect 4](https://effect.website/) services that run locally with [Rex](https://www.superlogical.com/rex/docs), git worktrees, remote Rex hosts, or any pluggable agent CLI (`claude`, `codex`, `amp`, `opencode`, or custom).

## Core Concepts

| Module | Role |
| --- | --- |
| `Thought` | Parses raw prompt input into structured thoughts with `/commands`, `@mentions`, `#tags`, and attachments. |
| `Orb` | Isolated workspace abstraction (`local`, `worktree`, `rex-host`, `sandbox`, or custom `OrbProvider` layer). |
| `Thread` | Persistent work unit (`T-...`) tracking events, orb state, active playbook/agent, and live Rex coordinates (`memory` & `jsonFile` stores). |
| `Triage` | Pluggable `Triager` service (`heuristic`, external CLI `command`, custom LLM `custom`, `chain`, `withConfidenceFloor`) returning `RouteToThread`, `StartNewThread`, `ForkThread`, `RunPlaybook`, `Clarify`, or `Defer`. |
| `Playbook` | Typed "then does xyz" workflows (`openLayout`, `launchAgent`, `sendToBlock`, `focusBlock`, `runShell`, `effectStep`) plus presets (`agentWorkspace`, `debugTriage`, `quickAsk`). |
| `Agent` | Pluggable coding agent specs (`claude`, `codex`, `amp`, `opencode`, `shell`, `custom`) with resume rules & prompt delivery modes. |
| `Forma` | Literate Forma Markdown (`harness.md`) compiler, cross-reference checker (exact `.md` `line:col` diagnostics), and live hydrator backed by `preludes/harness.lisp`. |
| `Multiplexer` | Pluggable terminal multiplexer service with built-in adapters for **Rex** (`Multiplexer.rex`), **Herdr** (`Multiplexer.herdr`), **tmux** (`Multiplexer.tmux`), in-memory simulator (`Multiplexer.memory`), and `Multiplexer.custom` for any other multiplexer. |
| `RexLayout` | Typed layout DSL compiling to `rex.layout.*` Lua, Rex control API JSON, or recursive splits on Herdr / tmux. |
| `RexConfig` | Typed Rex `init.lua` compiler for keybindings, modes, hosts, resume rules, custom actions, `rex.session.new_layer` floating launchers, and `rex.ui.input`/`rex.ui.pick`. |
| `Rex` | Direct low-level `Rex` service (`Rex.cli` + `Rex.memory`), liftable into `Multiplexer` via `Multiplexer.fromRexService`. |
| `Harness` | Ties triage, threads, orbs, playbooks, and Rex config compilation into one composable `Harness` service. |
| `Tui` | Zero-dependency Effect-native MVU prompt-input TUI builder with live triage preview, `/@/#` autocomplete, clarification picker, custom widgets/keys, raw TTY renderer (`Tui.terminal`), test driver (`Tui.memory`), and native Rex palette bridge (`Tui.toRexNativeConfig`). |

## Quick Start

```ts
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
} from "effect-thought";

const program = Effect.gen(function* () {
  const harness = yield* Harness.make({
    name: "My Meta Harness",
    playbooks: [
      Playbook.presets.agentWorkspace({ id: "feature-orb", agent: Agent.claude }),
      Playbook.presets.debugTriage({ id: "debug-triage", agent: Agent.codex }),
      Playbook.presets.quickAsk({ id: "quick-ask", agent: Agent.amp }),
    ],
    cliCommand: ["my-thought-cli"],
    launcher: { key: "cmd+shift+space", presentation: "floating" },
  });

  // Compile a ready-to-use ~/.config/rex/init.lua
  const lua = RexConfig.compile(harness.compileRexConfig());
  console.log(lua);

  // Open your custom prompt-input TUI
  const prompt = Tui.definePrompt({
    title: "Quick Thought",
    placeholder: "Start a thought... (/playbook, @thread, #tag)",
    showLivePreview: true,
  });

  return yield* Tui.run(harness, prompt);
});

const LiveLayer = Layer.mergeAll(
  Triage.heuristic(),
  Thread.jsonFile(".thought/threads.json"),
  Orb.worktree(),
  Multiplexer.herdr(), // or Multiplexer.rex(), Multiplexer.tmux(), Multiplexer.custom(...)
  Tui.terminal,
);

await Effect.runPromise(program.pipe(Effect.provide(LiveLayer)));
```

## Literate Forma Configuration (`harness.md`)

`effect-thought` ships a real [Forma](https://forma-lang.com) prelude at [`preludes/harness.lisp`](./preludes/harness.lisp) (and declares `"forma"` in `package.json`), so you can author your entire setup as a literate Markdown runbook — see [`examples/harness.md`](./examples/harness.md):

```bash
thought --init                       # Scaffold a starter ./harness.md
thought --check                      # Validate harness.md with exact file:line:col diagnostics
thought                              # Auto-discovers ./harness.md (or pass --config path/to/harness.md)
thought --config examples/harness.md --demo
thought --config examples/harness.md --print-lua
```

Inside `harness.md`, prose, tables, and ```` ```forma ignore ```` blocks are untouched, while executable ```` ```forma ```` blocks declare checked `(multiplexer ...)`, `(agent ...)`, `(orb ...)`, `(playbook ...)`, `(quick-action ...)`, `(tui ...)`, and `(harness ...)` forms.

## Quick-Open Dashboard TUI

`effect-thought` ships with a built-in CLI binary (`thought` / `effect-thought`) that opens a unified terminal dashboard with:
- **New Prompt** composer at the top (live triage preview + `/playbook`, `@thread`, `#tag` autocomplete)
- **Threads Overview** right below (status indicators, playbook/agent/orb metadata, live counts)
- **Per-Thread Quick Actions** — direct hotkeys (`[f]` Focus in Rex, `[a]` Attach prompt, `[k]` Fork, `[p]` Peek captured Rex output, `[t]` Run tests, `[d]` Done, `[x]` Archive) plus a `.` / `Space` Quick Actions Palette and extensible `extraThreadActions` via `Tui.threadAction(...)`.

```bash
pnpm tui:demo                      # Launch interactive dashboard seeded with sample threads
pnpm tui                           # Launch interactive dashboard (auto-detects Herdr / Rex / tmux)
thought --mux herdr                # Explicitly target Herdr
thought --mux rex                  # Explicitly target Rex
thought --mux tmux                 # Explicitly target tmux
thought --open-mux                 # Pop open the dashboard inside the active multiplexer
thought --print-lua                # Print generated Rex init.lua configuration
thought --install-rex              # Write & validate ~/.config/rex/init.lua
```

### Custom Per-Thread Quick Actions

```ts
const openTests = Tui.threadAction({
  id: "run-tests",
  key: "t",
  label: "Tests",
  description: "Run pnpm test inside this thread's Rex pane",
  run: ({ thread, harness }) =>
    Effect.map(harness.sendToThread(thread.id, "pnpm test", { enter: true }), () => ({
      _tag: "Notice" as const,
      message: `Sent pnpm test to @${thread.slug}`,
    })),
});

const prompt = Tui.definePrompt({
  title: "Thought Harness",
  extraThreadActions: [openTests],
});
```

## Try the Runnable Example

```bash
pnpm build
pnpm demo:lua   # Print the generated Rex init.lua configuration
pnpm demo:dry   # Run a one-shot thought triage & playbook execution
pnpm demo       # Launch the interactive example TUI
```
