---
id: personal-harness
version: 0.1.0
---

# Personal Thought Harness

This literate Forma document is both an engineering runbook and the live
configuration for `effect-thought`. Prose, tables, and non-Forma fences are
ignored; executable ` ```forma ` blocks are checked against
`preludes/harness.lisp` and hydrated with exact `harness.md:line:col`
diagnostics.

## Multiplexer & Agents

Use **Herdr** locally (swap `:herdr` to `:rex`, `:tmux`, or `:memory` anytime).

```forma
(multiplexer local
  :backend :herdr)

(agent claude
  :command "claude"
  :prompt-mode :positional
  :resume ["--resume" "{{threadId}}"])

(agent codex
  :command "codex"
  :prompt-mode :positional
  :resume ["resume" "{{threadId}}"])

(agent amp
  :command "amp"
  :prompt-mode :rex-input
  :resume ["threads" "continue" "{{threadId}}"]
  :uuid-prefix "T-")
```

## Orbs

Feature and bug threads can run in isolated worktrees or local directories.

```forma
(orb workspace
  :kind :local
  :cwd ".")

(orb isolated-branch
  :kind :worktree
  :repo "."
  :branch-prefix "thought/")
```

## Playbooks

Each playbook declares triggers, an orb, an agent, and a split layout that runs
across Herdr, Rex, and tmux.

```forma
(playbook feature-orb
  "Isolated agent workspace with a companion shell sidecar."
  :orb workspace
  :agent claude
  :mode :window
  :triggers {:commands ["work" "feat" "build"]
             :tags ["feature" "feat" "build"]
             :keywords ["build" "implement" "refactor" "feature" "add"]}
  :panes (hsplit 0.68
            (pane :agent :agent claude)
            (pane :sidecar)))

(playbook debug-triage
  "Three-pane bug investigation orb: agent + test runner + logs."
  :orb workspace
  :agent codex
  :mode :window
  :triggers {:commands ["debug" "bug" "fix"]
             :tags ["bug" "fix" "flaky" "incident"]
             :keywords ["fix" "flaky" "bug" "crash" "error" "failing"]}
  :panes (hsplit 0.60
            (pane :agent :agent codex)
            (vsplit 0.50
              (pane :tests :command ["pnpm" "test"])
              (pane :logs))))

(playbook quick-ask
  "Lightweight overlay pane for fast questions."
  :orb workspace
  :agent amp
  :mode :floating
  :triggers {:commands ["ask" "q"]
             :tags ["ask" "question" "quick"]
             :keywords ["why" "how" "what" "explain"]}
  :panes (pane :agent :agent amp))
```

## Per-Thread Quick Actions & Dashboard TUI

Custom quick actions appear alongside built-in `[f] Focus`, `[a] Attach`,
`[k] Fork`, `[p] Peek`, `[d] Done`, and `[x] Archive`.

```forma
(quick-action run-tests
  :key "t"
  :label "Tests"
  :description "Run pnpm test in this thread's pane"
  :send "pnpm test")

(quick-action open-pr
  :key "o"
  :label "Open PR"
  :description "Open a pull request from this thread's pane"
  :send "gh pr create --web")

(tui dashboard
  :title "Thought Harness"
  :placeholder "Start a thought... (/feature-orb, /debug-triage, @thread, #tag)"
  :launcher {:key "cmd+shift+space" :presentation :floating}
  :live-preview true
  :close-on-submit false
  :quick-actions [run-tests open-pr])

(harness personal
  :title "Personal Thought Harness"
  :multiplexer local
  :default-playbook feature-orb
  :playbooks [feature-orb debug-triage quick-ask]
  :tui dashboard)
```

Draft ideas opted out of checking:

```forma ignore
(orb remote-gpu :kind :rex-host :host "gpu-box")
```
