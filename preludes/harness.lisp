; harness.lisp
; -----------------------------------------------------------------------------
; Purpose: Forma prelude for literate `harness.md` meta-agent configurations
;          targeting `effect-thought` (multiplexers, agents, orbs, playbooks,
;          per-thread quick actions, and custom prompt-input TUIs).
; Requires: compiler.lisp
; Used by: `effect-thought/Forma` and any Forma host / language server.
; -----------------------------------------------------------------------------

(type MultiplexerIR
  {:kind "Multiplexer"
   :name Symbol
   :backend Keyword
   :host (Optional String)
   :session (Optional String)})

(type AgentIR
  {:kind "Agent"
   :name Symbol
   :command String
   :args (Optional (List String))
   :prompt-mode Keyword
   :prompt-flag (Optional String)
   :resume (Optional (List String))
   :uuid-prefix (Optional String)})

(type OrbIR
  {:kind "Orb"
   :name Symbol
   :orb-kind Keyword
   :cwd (Optional String)
   :repo (Optional String)
   :host (Optional String)
   :branch-prefix (Optional String)
   :base-branch (Optional String)})

(type PlaybookIR
  {:kind "Playbook"
   :name Symbol
   :doc String
   :orb (Optional Symbol)
   :agent (Optional Symbol)
   :mode Keyword
   :triggers (Optional Syntax)
   :panes Syntax})

(type QuickActionIR
  {:kind "QuickAction"
   :name Symbol
   :key String
   :label String
   :description (Optional String)
   :send (Optional String)
   :prefill (Optional String)
   :status (Optional Keyword)})

(type TuiIR
  {:kind "Tui"
   :name Symbol
   :title String
   :subtitle (Optional String)
   :placeholder (Optional String)
   :launcher (Optional Syntax)
   :live-preview (Optional Bool)
   :close-on-submit (Optional Bool)
   :quick-actions (Optional (List Symbol))})

(type HarnessIR
  {:kind "Harness"
   :name Symbol
   :title (Optional String)
   :multiplexer (Optional Symbol)
   :default-playbook Symbol
   :playbooks (List Symbol)
   :tui (Optional Symbol)})

(form (multiplexer name {:keys [backend host session]})
  "Declares a pluggable terminal multiplexer backend (:rex, :herdr, :tmux, :memory)."
  :types {:name (Declares MuxDecl)
          :backend (Union :rex :herdr :tmux :memory)
          :host (Optional String)
          :session (Optional String)}
  :ir MultiplexerIR
  {:kind "Multiplexer"
   :name name
   :backend backend
   :host host
   :session session})

(form (agent name {:keys [command args prompt-mode prompt-flag resume uuid-prefix]})
  "Declares an AI coding agent runner (claude, codex, amp, opencode, or custom CLI)."
  :types {:name (Declares AgentDecl)
          :command String
          :args (Optional (List String))
          :prompt-mode (Union :positional :flag :initial-input :rex-input)
          :prompt-flag (Optional String)
          :resume (Optional (List String))
          :uuid-prefix (Optional String)}
  :ir AgentIR
  {:kind "Agent"
   :name name
   :command command
   :args args
   :prompt-mode prompt-mode
   :prompt-flag prompt-flag
   :resume resume
   :uuid-prefix uuid-prefix})

(form (orb name {:keys [kind cwd repo host branch-prefix base-branch]})
  "Declares an Amp-Orb-inspired workspace provider specification (:local, :worktree, :rex-host)."
  :types {:name (Declares OrbDecl)
          :kind (Union :local :worktree :rex-host :sandbox :custom)
          :cwd (Optional String)
          :repo (Optional String)
          :host (Optional String)
          :branch-prefix (Optional String)
          :base-branch (Optional String)}
  :ir OrbIR
  {:kind "Orb"
   :name name
   :orb-kind kind
   :cwd cwd
   :repo repo
   :host host
   :branch-prefix branch-prefix
   :base-branch base-branch})

(form (playbook name doc {:keys [orb agent mode triggers panes]})
  "Declares a typed thought playbook with checked agent and orb references."
  :types {:name (Declares PlaybookDecl)
          :doc String
          :orb (Optional (Refers OrbDecl))
          :agent (Optional (Refers AgentDecl))
          :mode (Union :session :window :floating :split)
          :triggers (Optional Syntax)
          :panes Syntax}
  :ir PlaybookIR
  {:kind "Playbook"
   :name name
   :doc doc
   :orb orb
   :agent agent
   :mode mode
   :triggers triggers
   :panes panes})

(form (quick-action name {:keys [key label description send prefill status]})
  "Declares a per-thread quick action bound to a single hotkey in the Threads Overview."
  :types {:name (Declares QuickActionDecl)
          :key String
          :label String
          :description (Optional String)
          :send (Optional String)
          :prefill (Optional String)
          :status (Optional (Union :active :waiting :idle :done :archived))}
  :ir QuickActionIR
  {:kind "QuickAction"
   :name name
   :key key
   :label label
   :description description
   :send send
   :prefill prefill
   :status status})

(form (tui name {:keys [title subtitle placeholder launcher live-preview close-on-submit quick-actions]})
  "Declares the custom prompt-input & threads dashboard TUI configuration."
  :types {:name (Declares TuiDecl)
          :title String
          :subtitle (Optional String)
          :placeholder (Optional String)
          :launcher (Optional Syntax)
          :live-preview (Optional Bool)
          :close-on-submit (Optional Bool)
          :quick-actions (Optional (List (Refers QuickActionDecl)))}
  :ir TuiIR
  {:kind "Tui"
   :name name
   :title title
   :subtitle subtitle
   :placeholder placeholder
   :launcher launcher
   :live-preview live-preview
   :close-on-submit close-on-submit
   :quick-actions quick-actions})

(form (harness name {:keys [title multiplexer default-playbook playbooks tui]})
  "Wires a multiplexer, default playbook, playbook catalog, and TUI into a complete harness."
  :types {:name (Declares HarnessDecl)
          :title (Optional String)
          :multiplexer (Optional (Refers MuxDecl))
          :default-playbook (Refers PlaybookDecl)
          :playbooks (List (Refers PlaybookDecl))
          :tui (Optional (Refers TuiDecl))}
  :ir HarnessIR
  {:kind "Harness"
   :name name
   :title title
   :multiplexer multiplexer
   :default-playbook default-playbook
   :playbooks playbooks
   :tui tui})
