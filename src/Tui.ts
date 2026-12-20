import { Context, Effect, Layer } from "effect";
import type { HarnessError } from "./Errors.js";
import { TuiError } from "./Errors.js";
import type * as Harness from "./Harness.js";
import type * as Playbook from "./Playbook.js";
import * as RexConfig from "./RexConfig.js";
import type * as Thought from "./Thought.js";
import type * as Thread from "./Thread.js";
import type * as Triage from "./Triage.js";

export type TuiMode = "capture" | "threads" | "playbooks" | "actions" | "clarify";

export interface TuiTheme {
  readonly accent: string;
  readonly muted: string;
  readonly success: string;
  readonly warning: string;
  readonly error: string;
  readonly border: string;
  readonly highlight: string;
  readonly bold: string;
  readonly reset: string;
  readonly noColor?: boolean;
}

export const defaultTheme: TuiTheme = {
  accent: "\x1b[36m",
  muted: "\x1b[90m",
  success: "\x1b[32m",
  warning: "\x1b[33m",
  error: "\x1b[31m",
  border: "\x1b[38;5;240m",
  highlight: "\x1b[7m",
  bold: "\x1b[1m",
  reset: "\x1b[0m",
};

export const plainTheme: TuiTheme = {
  accent: "",
  muted: "",
  success: "",
  warning: "",
  error: "",
  border: "",
  highlight: "",
  bold: "",
  reset: "",
  noColor: true,
};

export interface KeyEvent {
  readonly name: string;
  readonly sequence: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

export interface Suggestion {
  readonly kind: "command" | "thread" | "tag";
  readonly insertText: string;
  readonly label: string;
  readonly detail?: string;
}

export interface Viewport {
  readonly columns: number;
  readonly rows: number;
}

export interface PeekDrawer {
  readonly threadId: string;
  readonly title: string;
  readonly content: string;
}

export interface ThreadActionContext {
  readonly thread: Thread.Thread;
  readonly harness: Harness.HarnessShape;
  readonly state: TuiState;
}

export type ThreadActionResult =
  | {
      readonly _tag: "Notice";
      readonly message: string;
      readonly close?: boolean;
      readonly refresh?: boolean;
    }
  | {
      readonly _tag: "PrefillPrompt";
      readonly text: string;
      readonly statusMessage?: string;
    }
  | {
      readonly _tag: "Peek";
      readonly title: string;
      readonly content: string;
    }
  | {
      readonly _tag: "Done";
      readonly close?: boolean;
    };

export interface ThreadQuickAction {
  readonly id: string;
  /** Single-key shortcut while a thread is focused (e.g. `f`, `a`, `k`, `p`, `d`, `x`). */
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  /** Optional predicate to enable this action only for matching threads. */
  readonly when?: (thread: Thread.Thread) => boolean;
  readonly run: (
    ctx: ThreadActionContext,
  ) => Effect.Effect<ThreadActionResult, HarnessError | TuiError>;
}

export interface TuiState {
  readonly mode: TuiMode;
  readonly input: string;
  readonly cursor: number;
  readonly history: readonly string[];
  readonly historyIndex: number;
  readonly selectedIndex: number;
  readonly selectedThreadIndex: number;
  readonly selectedActionIndex: number;
  readonly threads: readonly Thread.Thread[];
  readonly playbooks: readonly Playbook.Playbook[];
  readonly preview?: Harness.PreviewResult;
  readonly peek?: PeekDrawer;
  readonly clarification?: {
    readonly thought: Thought.Thought;
    readonly decision: Triage.ClarifyDecision;
  };
  readonly lastOutcome?: Harness.HarnessOutcome;
  readonly statusMessage?: string;
  readonly error?: string;
  readonly exited: boolean;
}

export type TuiCommand =
  | { readonly _tag: "None" }
  | { readonly _tag: "Preview" }
  | { readonly _tag: "Submit"; readonly text: string }
  | {
      readonly _tag: "ResolveClarification";
      readonly thought: Thought.Thought;
      readonly decision: Triage.ConcreteDecision;
    }
  | { readonly _tag: "FocusThread"; readonly threadId: string }
  | {
      readonly _tag: "RunThreadAction";
      readonly threadId: string;
      readonly actionId: string;
    }
  | { readonly _tag: "RefreshThreads" }
  | { readonly _tag: "Quit" };

export interface CustomTuiCommand {
  readonly name: string;
  readonly description: string;
  readonly run?: (state: TuiState) => TuiState;
}

export interface TuiWidgets {
  readonly header?: (state: TuiState, viewport: Viewport) => readonly string[];
  readonly belowInput?: (state: TuiState, viewport: Viewport) => readonly string[];
  readonly footer?: (state: TuiState, viewport: Viewport) => readonly string[];
}

export interface PromptTuiSpec {
  readonly title: string;
  readonly subtitle?: string;
  readonly placeholder?: string;
  readonly promptSymbol?: string;
  readonly theme?: Partial<TuiTheme>;
  readonly showLivePreview?: boolean;
  readonly showThreadList?: boolean;
  readonly showPlaybooks?: boolean;
  readonly maxVisibleThreads?: number;
  readonly closeOnSubmit?: boolean;
  readonly initialInput?: string;
  /** Quick actions available on each thread. Defaults to `defaultThreadActions`. */
  readonly threadActions?: readonly ThreadQuickAction[];
  /** Extra custom quick actions appended to the default thread actions. */
  readonly extraThreadActions?: readonly ThreadQuickAction[];
  readonly customCommands?: readonly CustomTuiCommand[];
  readonly widgets?: TuiWidgets;
  readonly onKey?: (
    key: KeyEvent,
    state: TuiState,
  ) => { readonly state: TuiState; readonly command?: TuiCommand } | undefined;
}

export interface TuiSessionResult {
  readonly outcomes: readonly Harness.HarnessOutcome[];
  readonly finalState: TuiState;
  readonly frames: readonly string[];
}

export interface TuiRendererShape {
  readonly run: (
    harness: Harness.HarnessShape,
    spec: PromptTuiSpec,
  ) => Effect.Effect<TuiSessionResult, TuiError | HarnessError>;
}

export class TuiRenderer extends Context.Service<TuiRenderer, TuiRendererShape>()(
  "effect-thought/TuiRenderer",
) {}

export const layer = (renderer: TuiRendererShape) => Layer.succeed(TuiRenderer, renderer);

/** Helper to define a custom prompt-input & threads dashboard TUI specification. */
export const definePrompt = (spec: PromptTuiSpec): PromptTuiSpec => spec;

/** Helper to define a typed per-thread quick action. */
export const threadAction = (action: ThreadQuickAction): ThreadQuickAction => action;

/**
 * Built-in per-thread quick actions shown in the Threads Overview and Action Palette.
 */
export const defaultThreadActions: readonly ThreadQuickAction[] = [
  threadAction({
    id: "focus",
    key: "f",
    label: "Focus",
    description: "Jump to this thread's terminal multiplexer pane",
    run: ({ thread, harness }) =>
      Effect.map(harness.focusThread(thread.id), () => ({
        _tag: "Notice" as const,
        message: `Focused @${thread.slug} in ${thread.mux?.backend ?? harness.backend}`,
        close: true,
      })),
  }),
  threadAction({
    id: "attach",
    key: "a",
    label: "Attach",
    description: "Compose a follow-up prompt routed to this thread",
    run: ({ thread }) =>
      Effect.succeed({
        _tag: "PrefillPrompt" as const,
        text: `@${thread.slug} `,
        statusMessage: `Attaching follow-up to @${thread.slug}`,
      }),
  }),
  threadAction({
    id: "fork",
    key: "k",
    label: "Fork",
    description: "Fork a new thread / orb from this thread",
    run: ({ thread }) =>
      Effect.succeed({
        _tag: "PrefillPrompt" as const,
        text: `/fork @${thread.slug} `,
        statusMessage: `Forking from @${thread.slug}`,
      }),
  }),
  threadAction({
    id: "peek",
    key: "p",
    label: "Peek",
    description: "Capture live terminal output from this thread's pane",
    run: ({ thread, harness }) =>
      Effect.map(harness.captureThread(thread.id, { trim: true }), ({ output }) => {
        const paneId = thread.mux?.paneId ?? thread.rex.blockId;
        return {
          _tag: "Peek" as const,
          title: `@${thread.slug}${paneId ? ` (${paneId})` : ""}`,
          content:
            output.length > 0
              ? output
              : `(no terminal output captured yet — last event: ${thread.events[thread.events.length - 1]?.summary ?? thread.summary})`,
        };
      }),
  }),
  threadAction({
    id: "done",
    key: "d",
    label: "Done",
    description: "Mark thread done and put its orb to sleep",
    when: (thread) => thread.status !== "done",
    run: ({ thread, harness }) =>
      Effect.map(harness.setThreadStatus(thread.id, "done"), () => ({
        _tag: "Notice" as const,
        message: `Marked @${thread.slug} done`,
        refresh: true,
      })),
  }),
  threadAction({
    id: "archive",
    key: "x",
    label: "Archive",
    description: "Archive thread and put its orb to sleep",
    when: (thread) => thread.status !== "archived",
    run: ({ thread, harness }) =>
      Effect.map(harness.archiveThread(thread.id), () => ({
        _tag: "Notice" as const,
        message: `Archived @${thread.slug}`,
        refresh: true,
      })),
  }),
];

/** Resolve the active quick actions list for a given thread. */
export const actionsForThread = (
  spec: PromptTuiSpec,
  thread: Thread.Thread | undefined,
): readonly ThreadQuickAction[] => {
  const configured = spec.threadActions ?? [
    ...defaultThreadActions,
    ...(spec.extraThreadActions ?? []),
  ];
  if (!thread) return configured;
  return configured.filter((a) => (a.when ? a.when(thread) : true));
};

const resolveTheme = (spec: PromptTuiSpec): TuiTheme => {
  if (spec.theme?.noColor) return plainTheme;
  return { ...defaultTheme, ...spec.theme };
};

export const initialState = (
  threads: readonly Thread.Thread[],
  playbooks: readonly Playbook.Playbook[],
  spec: PromptTuiSpec,
): TuiState => {
  const start = spec.initialInput ?? "";
  return {
    mode: "capture",
    input: start,
    cursor: start.length,
    history: [],
    historyIndex: -1,
    selectedIndex: 0,
    selectedThreadIndex: 0,
    selectedActionIndex: 0,
    threads,
    playbooks,
    exited: false,
  };
};

interface ActiveToken {
  readonly prefix: "/" | "@" | "#";
  readonly query: string;
  readonly start: number;
  readonly end: number;
}

const findActiveToken = (input: string, cursor: number): ActiveToken | undefined => {
  const before = input.slice(0, cursor);
  const match = /(?:^|\s)([/@#])([a-zA-Z0-9._:/-]*)$/.exec(before);
  if (!match || !match[1]) return undefined;
  const prefix = match[1] as "/" | "@" | "#";
  const query = match[2] ?? "";
  const tokenLen = 1 + query.length;
  return {
    prefix,
    query: query.toLowerCase(),
    start: cursor - tokenLen,
    end: cursor,
  };
};

/** Compute contextual autocomplete suggestions for `/commands`, `@threads`, and `#tags`. */
export const computeSuggestions = (state: TuiState, spec: PromptTuiSpec): readonly Suggestion[] => {
  if (state.mode !== "capture") return [];
  const token = findActiveToken(state.input, state.cursor);
  if (!token) return [];

  if (token.prefix === "/") {
    const builtIns: Suggestion[] = [
      { kind: "command", insertText: "/new ", label: "/new", detail: "Force a new thread" },
      { kind: "command", insertText: "/attach ", label: "/attach", detail: "Attach to a thread" },
      { kind: "command", insertText: "/fork ", label: "/fork", detail: "Fork an existing thread" },
      { kind: "command", insertText: "/defer ", label: "/defer", detail: "Defer thought to inbox" },
    ];
    const fromPlaybooks: Suggestion[] = state.playbooks.map((pb) => ({
      kind: "command",
      insertText: `/${pb.id} `,
      label: `/${pb.id}`,
      detail: pb.title,
    }));
    const fromCustom: Suggestion[] = (spec.customCommands ?? []).map((cmd) => ({
      kind: "command",
      insertText: `/${cmd.name} `,
      label: `/${cmd.name}`,
      detail: cmd.description,
    }));
    const all = [...fromPlaybooks, ...builtIns, ...fromCustom];
    return all.filter((s) => s.label.slice(1).toLowerCase().includes(token.query)).slice(0, 6);
  }

  if (token.prefix === "@") {
    return state.threads
      .filter(
        (t) =>
          t.slug.toLowerCase().includes(token.query) ||
          t.title.toLowerCase().includes(token.query) ||
          t.orb.name.toLowerCase().includes(token.query),
      )
      .slice(0, 6)
      .map((t) => ({
        kind: "thread" as const,
        insertText: `@${t.slug} `,
        label: `@${t.slug}`,
        detail: `${t.title} [${t.status}]`,
      }));
  }

  const tagSet = new Set<string>();
  for (const t of state.threads) {
    for (const tag of t.tags) tagSet.add(tag);
  }
  for (const pb of state.playbooks) {
    for (const tag of pb.triggers?.tags ?? []) tagSet.add(tag);
  }
  return [...tagSet]
    .filter((tag) => tag.toLowerCase().includes(token.query))
    .slice(0, 6)
    .map((tag) => ({
      kind: "tag" as const,
      insertText: `#${tag} `,
      label: `#${tag}`,
    }));
};

const applySuggestion = (state: TuiState, suggestion: Suggestion): TuiState => {
  const token = findActiveToken(state.input, state.cursor);
  if (!token) return state;
  const nextInput =
    state.input.slice(0, token.start) + suggestion.insertText + state.input.slice(token.end);
  return {
    ...state,
    input: nextInput,
    cursor: token.start + suggestion.insertText.length,
    selectedIndex: 0,
  };
};

/**
 * Parse raw stdin terminal escape sequences into structured `KeyEvent`s.
 */
export const parseKeySequence = (chunk: string): KeyEvent[] => {
  const events: KeyEvent[] = [];
  let i = 0;
  while (i < chunk.length) {
    const rest = chunk.slice(i);
    if (rest.startsWith("\x1b[A")) {
      events.push({ name: "up", sequence: "\x1b[A", ctrl: false, alt: false, shift: false });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b[B")) {
      events.push({ name: "down", sequence: "\x1b[B", ctrl: false, alt: false, shift: false });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b[C")) {
      events.push({ name: "right", sequence: "\x1b[C", ctrl: false, alt: false, shift: false });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b[D")) {
      events.push({ name: "left", sequence: "\x1b[D", ctrl: false, alt: false, shift: false });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b[Z")) {
      events.push({ name: "tab", sequence: "\x1b[Z", ctrl: false, alt: false, shift: true });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b[3~")) {
      events.push({ name: "delete", sequence: "\x1b[3~", ctrl: false, alt: false, shift: false });
      i += 4;
      continue;
    }
    if (rest.startsWith("\x1b[H") || rest.startsWith("\x1bOH")) {
      events.push({
        name: "home",
        sequence: rest.slice(0, 3),
        ctrl: false,
        alt: false,
        shift: false,
      });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b[F") || rest.startsWith("\x1bOF")) {
      events.push({
        name: "end",
        sequence: rest.slice(0, 3),
        ctrl: false,
        alt: false,
        shift: false,
      });
      i += 3;
      continue;
    }
    if (rest.startsWith("\x1b\r") || rest.startsWith("\x1b\n")) {
      events.push({
        name: "return",
        sequence: rest.slice(0, 2),
        ctrl: false,
        alt: true,
        shift: false,
      });
      i += 2;
      continue;
    }

    const ch = chunk[i]!;
    const code = ch.charCodeAt(0);
    if (ch === "\x1b") {
      events.push({ name: "escape", sequence: ch, ctrl: false, alt: false, shift: false });
    } else if (ch === "\r" || ch === "\n") {
      events.push({ name: "return", sequence: ch, ctrl: false, alt: false, shift: false });
    } else if (ch === "\t") {
      events.push({ name: "tab", sequence: ch, ctrl: false, alt: false, shift: false });
    } else if (code === 127 || code === 8) {
      events.push({ name: "backspace", sequence: ch, ctrl: false, alt: false, shift: false });
    } else if (code >= 1 && code <= 26) {
      const letter = String.fromCharCode(code + 96);
      events.push({ name: letter, sequence: ch, ctrl: true, alt: false, shift: false });
    } else {
      events.push({
        name: ch,
        sequence: ch,
        ctrl: false,
        alt: false,
        shift: ch !== ch.toLowerCase(),
      });
    }
    i += 1;
  }
  return events;
};

const cycleMode = (mode: TuiMode, reverse = false): TuiMode => {
  const order: readonly TuiMode[] = ["capture", "threads", "playbooks"];
  const idx = order.indexOf(mode);
  if (idx < 0) return "capture";
  const next = (idx + (reverse ? -1 : 1) + order.length) % order.length;
  return order[next]!;
};

const currentThread = (state: TuiState): Thread.Thread | undefined => {
  if (state.threads.length === 0) return undefined;
  return state.threads[state.selectedThreadIndex % state.threads.length];
};

/**
 * Pure deterministic reducer for the unified Prompt + Threads Overview + Quick Actions TUI.
 */
export const reduce = (
  state: TuiState,
  key: KeyEvent,
  spec: PromptTuiSpec,
): { readonly state: TuiState; readonly command: TuiCommand } => {
  if (spec.onKey) {
    const custom = spec.onKey(key, state);
    if (custom) {
      return { state: custom.state, command: custom.command ?? { _tag: "None" } };
    }
  }

  // Global quit keys
  if ((key.ctrl && key.name === "c") || (key.ctrl && key.name === "d")) {
    return { state: { ...state, exited: true }, command: { _tag: "Quit" } };
  }

  // Escape backs out cleanly layer by layer: actions -> clarify -> peek -> non-capture -> quit
  if (key.name === "escape") {
    if (state.mode === "actions") {
      return {
        state: { ...state, mode: "threads", selectedActionIndex: 0 },
        command: { _tag: "None" },
      };
    }
    if (state.mode === "clarify") {
      const { clarification: _drop, ...rest } = state;
      return {
        state: {
          ...rest,
          mode: "capture",
          selectedIndex: 0,
          statusMessage: "Clarification cancelled",
        },
        command: { _tag: "None" },
      };
    }
    if (state.peek) {
      const { peek: _drop, ...rest } = state;
      return { state: rest, command: { _tag: "None" } };
    }
    if (state.mode !== "capture") {
      return { state: { ...state, mode: "capture", selectedIndex: 0 }, command: { _tag: "None" } };
    }
    return { state: { ...state, exited: true }, command: { _tag: "Quit" } };
  }

  // Clarification picker mode
  if (state.mode === "clarify" && state.clarification) {
    const options = state.clarification.decision.options;
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      const next =
        options.length === 0 ? 0 : (state.selectedIndex - 1 + options.length) % options.length;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      const next = options.length === 0 ? 0 : (state.selectedIndex + 1) % options.length;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (/^[1-9]$/.test(key.name)) {
      const idx = Number(key.name) - 1;
      const picked = options[idx];
      if (picked) {
        return {
          state: { ...state, selectedIndex: idx },
          command: {
            _tag: "ResolveClarification",
            thought: state.clarification.thought,
            decision: picked.decision,
          },
        };
      }
    }
    if (key.name === "return") {
      const picked = options[state.selectedIndex];
      if (picked) {
        return {
          state,
          command: {
            _tag: "ResolveClarification",
            thought: state.clarification.thought,
            decision: picked.decision,
          },
        };
      }
    }
    return { state, command: { _tag: "None" } };
  }

  // Thread Quick-Actions Palette mode
  if (state.mode === "actions") {
    const thread = currentThread(state);
    const actions = actionsForThread(spec, thread);
    if (!thread || actions.length === 0) {
      return { state: { ...state, mode: "threads" }, command: { _tag: "None" } };
    }
    if (key.name === "up" || (key.ctrl && key.name === "p") || key.name === "k") {
      const next = (state.selectedActionIndex - 1 + actions.length) % actions.length;
      return { state: { ...state, selectedActionIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "j") {
      const next = (state.selectedActionIndex + 1) % actions.length;
      return { state: { ...state, selectedActionIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "return") {
      const chosen = actions[state.selectedActionIndex % actions.length]!;
      return {
        state: { ...state, mode: "threads", selectedActionIndex: 0 },
        command: { _tag: "RunThreadAction", threadId: thread.id, actionId: chosen.id },
      };
    }
    if (/^[1-9]$/.test(key.name)) {
      const chosen = actions[Number(key.name) - 1];
      if (chosen) {
        return {
          state: { ...state, mode: "threads", selectedActionIndex: 0 },
          command: { _tag: "RunThreadAction", threadId: thread.id, actionId: chosen.id },
        };
      }
    }
    const byHotkey = actions.find(
      (a) => !key.ctrl && !key.alt && a.key.toLowerCase() === key.name.toLowerCase(),
    );
    if (byHotkey) {
      return {
        state: { ...state, mode: "threads", selectedActionIndex: 0 },
        command: { _tag: "RunThreadAction", threadId: thread.id, actionId: byHotkey.id },
      };
    }
    return { state, command: { _tag: "None" } };
  }

  // Tab handling: apply autocomplete suggestion in capture mode if present, else cycle focus
  if (key.name === "tab") {
    const suggestions = computeSuggestions(state, spec);
    if (state.mode === "capture" && suggestions.length > 0 && !key.shift) {
      const chosen = suggestions[state.selectedIndex % suggestions.length]!;
      return {
        state: applySuggestion(state, chosen),
        command: { _tag: "Preview" },
      };
    }
    return {
      state: { ...state, mode: cycleMode(state.mode, key.shift), selectedIndex: 0 },
      command: { _tag: "None" },
    };
  }

  // Threads Overview mode (with inline + palette quick actions)
  if (state.mode === "threads") {
    const len = state.threads.length;
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      const next = len === 0 ? 0 : (state.selectedThreadIndex - 1 + len) % len;
      return { state: { ...state, selectedThreadIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "j") {
      const next = len === 0 ? 0 : (state.selectedThreadIndex + 1) % len;
      return { state: { ...state, selectedThreadIndex: next }, command: { _tag: "None" } };
    }
    // Quick jump back to New Prompt composer
    if (!key.ctrl && !key.alt && (key.name === "n" || key.name === "i" || key.name === "/")) {
      const nextInput = key.name === "/" ? "/" : state.input;
      return {
        state: { ...state, mode: "capture", input: nextInput, cursor: nextInput.length },
        command: key.name === "/" ? { _tag: "Preview" } : { _tag: "None" },
      };
    }
    if (len > 0) {
      const thread = currentThread(state)!;
      const actions = actionsForThread(spec, thread);

      // Open the quick-actions palette for the selected thread
      if (!key.ctrl && !key.alt && (key.name === "." || key.name === " ")) {
        return {
          state: { ...state, mode: "actions", selectedActionIndex: 0 },
          command: { _tag: "None" },
        };
      }

      // Direct Enter focuses the thread in Rex
      if (key.name === "return") {
        return {
          state: { ...state, statusMessage: `Focused thread ${thread.slug}` },
          command: { _tag: "FocusThread", threadId: thread.id },
        };
      }

      // Direct single-key quick action dispatch (f/a/k/p/d/x or any custom hotkey)
      if (!key.ctrl && !key.alt) {
        const matched = actions.find((a) => a.key.toLowerCase() === key.name.toLowerCase());
        if (matched) {
          return {
            state,
            command: { _tag: "RunThreadAction", threadId: thread.id, actionId: matched.id },
          };
        }
      }
    }
    return { state, command: { _tag: "None" } };
  }

  // Playbooks browser mode
  if (state.mode === "playbooks") {
    const len = state.playbooks.length;
    if (key.name === "up" || (key.ctrl && key.name === "p") || key.name === "k") {
      const next = len === 0 ? 0 : (state.selectedIndex - 1 + len) % len;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "j") {
      const next = len === 0 ? 0 : (state.selectedIndex + 1) % len;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "return" && len > 0) {
      const pb = state.playbooks[state.selectedIndex % len]!;
      const nextInput = `/${pb.id} `;
      return {
        state: {
          ...state,
          mode: "capture",
          input: nextInput,
          cursor: nextInput.length,
          selectedIndex: 0,
        },
        command: { _tag: "Preview" },
      };
    }
    return { state, command: { _tag: "None" } };
  }

  // Capture (New Prompt) mode editing & submission
  const suggestions = computeSuggestions(state, spec);

  if (key.name === "up" || (key.ctrl && key.name === "p")) {
    if (suggestions.length > 0) {
      const next = (state.selectedIndex - 1 + suggestions.length) % suggestions.length;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (state.history.length > 0) {
      const nextIdx =
        state.historyIndex < 0 ? state.history.length - 1 : Math.max(0, state.historyIndex - 1);
      const entry = state.history[nextIdx] ?? "";
      return {
        state: { ...state, historyIndex: nextIdx, input: entry, cursor: entry.length },
        command: { _tag: "Preview" },
      };
    }
    return { state, command: { _tag: "None" } };
  }

  if (key.name === "down" || (key.ctrl && key.name === "n")) {
    if (suggestions.length > 0) {
      const next = (state.selectedIndex + 1) % suggestions.length;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (state.historyIndex >= 0) {
      const nextIdx = state.historyIndex + 1;
      if (nextIdx >= state.history.length) {
        return {
          state: { ...state, historyIndex: -1, input: "", cursor: 0 },
          command: { _tag: "Preview" },
        };
      }
      const entry = state.history[nextIdx] ?? "";
      return {
        state: { ...state, historyIndex: nextIdx, input: entry, cursor: entry.length },
        command: { _tag: "Preview" },
      };
    }
    // Pressing down from an empty prompt jumps straight into the Threads Overview!
    if (state.input.length === 0 && state.threads.length > 0) {
      return {
        state: { ...state, mode: "threads" },
        command: { _tag: "None" },
      };
    }
    return { state, command: { _tag: "None" } };
  }

  if (key.name === "left") {
    return {
      state: { ...state, cursor: Math.max(0, state.cursor - 1) },
      command: { _tag: "None" },
    };
  }
  if (key.name === "right") {
    return {
      state: { ...state, cursor: Math.min(state.input.length, state.cursor + 1) },
      command: { _tag: "None" },
    };
  }
  if (key.name === "home" || (key.ctrl && key.name === "a")) {
    return { state: { ...state, cursor: 0 }, command: { _tag: "None" } };
  }
  if (key.name === "end" || (key.ctrl && key.name === "e")) {
    return { state: { ...state, cursor: state.input.length }, command: { _tag: "None" } };
  }
  if (key.ctrl && key.name === "u") {
    return {
      state: { ...state, input: state.input.slice(state.cursor), cursor: 0, selectedIndex: 0 },
      command: { _tag: "Preview" },
    };
  }
  if (key.ctrl && key.name === "k") {
    return {
      state: { ...state, input: state.input.slice(0, state.cursor), selectedIndex: 0 },
      command: { _tag: "Preview" },
    };
  }
  if (key.ctrl && key.name === "w") {
    const before = state.input.slice(0, state.cursor).replace(/\S+\s*$/, "");
    const nextInput = before + state.input.slice(state.cursor);
    return {
      state: { ...state, input: nextInput, cursor: before.length, selectedIndex: 0 },
      command: { _tag: "Preview" },
    };
  }

  if (key.name === "backspace") {
    if (state.cursor === 0) return { state, command: { _tag: "None" } };
    const nextInput = state.input.slice(0, state.cursor - 1) + state.input.slice(state.cursor);
    return {
      state: { ...state, input: nextInput, cursor: state.cursor - 1, selectedIndex: 0 },
      command: { _tag: "Preview" },
    };
  }

  if (key.name === "delete") {
    if (state.cursor >= state.input.length) return { state, command: { _tag: "None" } };
    const nextInput = state.input.slice(0, state.cursor) + state.input.slice(state.cursor + 1);
    return {
      state: { ...state, input: nextInput, selectedIndex: 0 },
      command: { _tag: "Preview" },
    };
  }

  if (key.name === "return") {
    if (key.alt) {
      const nextInput = `${state.input.slice(0, state.cursor)}\n${state.input.slice(state.cursor)}`;
      return {
        state: { ...state, input: nextInput, cursor: state.cursor + 1 },
        command: { _tag: "Preview" },
      };
    }
    const trimmed = state.input.trim();
    if (trimmed.length === 0) return { state, command: { _tag: "None" } };

    // Handle local custom TUI commands if matched
    if (trimmed.startsWith("/") && spec.customCommands) {
      const cmdName = trimmed.slice(1).split(/\s+/, 1)[0]?.toLowerCase();
      const customCmd = spec.customCommands.find((c) => c.name.toLowerCase() === cmdName);
      if (customCmd?.run) {
        return { state: customCmd.run(state), command: { _tag: "None" } };
      }
    }

    const nextHistory = [...state.history, trimmed];
    return {
      state: {
        ...state,
        history: nextHistory,
        historyIndex: -1,
        selectedIndex: 0,
      },
      command: { _tag: "Submit", text: trimmed },
    };
  }

  if (!key.ctrl && !key.alt && key.sequence.length === 1 && key.sequence.charCodeAt(0) >= 32) {
    const nextInput =
      state.input.slice(0, state.cursor) + key.sequence + state.input.slice(state.cursor);
    const { error: _e, ...rest } = state;
    return {
      state: { ...rest, input: nextInput, cursor: state.cursor + 1, selectedIndex: 0 },
      command: { _tag: "Preview" },
    };
  }

  return { state, command: { _tag: "None" } };
};

const truncate = (text: string, width: number): string => {
  if (width <= 1) return text.slice(0, Math.max(0, width));
  return text.length <= width ? text : `${text.slice(0, width - 1)}…`;
};

const statusGlyph = (status: Thread.ThreadStatus, theme: TuiTheme): string => {
  switch (status) {
    case "active":
      return `${theme.success}●${theme.reset}`;
    case "waiting":
      return `${theme.warning}◐${theme.reset}`;
    case "idle":
      return `${theme.muted}○${theme.reset}`;
    case "done":
      return `${theme.accent}✓${theme.reset}`;
    case "archived":
      return `${theme.muted}×${theme.reset}`;
  }
};

const formatAge = (iso: string): string => {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
};

const formatThreadSummaryCounts = (threads: readonly Thread.Thread[], theme: TuiTheme): string => {
  const active = threads.filter((t) => t.status === "active").length;
  const waiting = threads.filter((t) => t.status === "waiting").length;
  const done = threads.filter((t) => t.status === "done").length;
  const parts: string[] = [];
  if (active > 0) parts.push(`${theme.success}● ${active} active${theme.reset}`);
  if (waiting > 0) parts.push(`${theme.warning}◐ ${waiting} waiting${theme.reset}`);
  if (done > 0) parts.push(`${theme.accent}✓ ${done} done${theme.reset}`);
  return parts.length > 0 ? parts.join("  ") : `${theme.muted}0 threads${theme.reset}`;
};

const formatQuickActionStrip = (actions: readonly ThreadQuickAction[], theme: TuiTheme): string => {
  const items = actions.map((a) => `${theme.accent}[${a.key}]${theme.reset} ${a.label}`);
  items.push(`${theme.muted}[.] More${theme.reset}`);
  return items.join("  ");
};

const formatDecisionPreview = (preview: Harness.PreviewResult, theme: TuiTheme): string => {
  const d = preview.decision;
  const pct = `${Math.round(d.confidence * 100)}%`;
  switch (d._tag) {
    case "RouteToThread": {
      const target = preview.topThreads.find((m) => m.thread.id === d.threadId)?.thread;
      return `${theme.success}→ Attach${theme.reset} ${theme.bold}@${target?.slug ?? d.threadId}${theme.reset} ${theme.muted}(${pct} · ${d.reason})${theme.reset}`;
    }
    case "StartNewThread":
      return `${theme.accent}✦ New Thread${theme.reset} ${theme.bold}${d.slug}${theme.reset} ${theme.muted}via /${d.playbook} (${pct})${theme.reset}`;
    case "ForkThread":
      return `${theme.warning}⑂ Fork${theme.reset} ${theme.bold}${d.slug}${theme.reset} ${theme.muted}via /${d.playbook} (${pct})${theme.reset}`;
    case "RunPlaybook":
      return `${theme.accent}▶ Playbook${theme.reset} ${theme.bold}/${d.playbook}${theme.reset} ${theme.muted}(${d.reason})${theme.reset}`;
    case "Clarify":
      return `${theme.warning}? Clarify${theme.reset} ${theme.muted}${d.question} (${d.options.length} choices)${theme.reset}`;
    case "Defer":
      return `${theme.muted}◷ Defer to inbox (${d.reason})${theme.reset}`;
  }
};

const formatOutcomeBanner = (outcome: Harness.HarnessOutcome, theme: TuiTheme): string => {
  switch (outcome._tag) {
    case "RoutedToThread":
      return `${theme.success}✓ Attached to @${outcome.thread.slug}${theme.reset} ${theme.muted}(${outcome.run.trace.length} steps)${theme.reset}`;
    case "StartedThread":
      return `${theme.success}✓ Started @${outcome.thread.slug}${theme.reset} ${theme.muted}via /${outcome.decision.playbook} (${outcome.thread.orb.kind})${theme.reset}`;
    case "ForkedThread":
      return `${theme.success}✓ Forked @${outcome.thread.slug}${theme.reset} ${theme.muted}from ${outcome.sourceThreadId}${theme.reset}`;
    case "RanPlaybook":
      return `${theme.success}✓ Ran /${outcome.decision.playbook}${theme.reset}`;
    case "Deferred":
      return `${theme.muted}✓ Deferred to @${outcome.thread.slug}${theme.reset}`;
    case "NeedsClarification":
      return `${theme.warning}? Choose how to route this thought${theme.reset}`;
  }
};

const renderThreadOverviewLines = (
  state: TuiState,
  spec: PromptTuiSpec,
  theme: TuiTheme,
  innerWidth: number,
  focused: boolean,
): string[] => {
  const lines: string[] = [];
  const limit = spec.maxVisibleThreads ?? (focused ? 8 : 5);
  const heading = focused
    ? `${theme.accent}${theme.bold}THREADS OVERVIEW${theme.reset} ${theme.muted}— ↑/↓ select · Enter focus · . quick actions · n new prompt${theme.reset}`
    : `${theme.muted}THREADS OVERVIEW — Tab or ↓ to focus & run quick actions${theme.reset}`;
  lines.push(heading);

  if (state.threads.length === 0) {
    lines.push(
      `  ${theme.muted}No active threads yet. Type a thought above to spin up your first orb.${theme.reset}`,
    );
    return lines;
  }

  const visible = state.threads.slice(0, limit);
  const activeIdx = state.selectedThreadIndex % state.threads.length;

  visible.forEach((t, idx) => {
    const isSelected = idx === activeIdx;
    const pointer = isSelected
      ? focused
        ? `${theme.accent}▸${theme.reset}`
        : `${theme.muted}▸${theme.reset}`
      : " ";
    const glyph = statusGlyph(t.status, theme);
    const meta = [t.playbook, t.agent, t.orb.kind].filter(Boolean).join(" · ");
    const age = formatAge(t.updatedAt);
    const tags =
      t.tags.length > 0
        ? ` ${theme.muted}${t.tags.map((tag) => `#${tag}`).join(" ")}${theme.reset}`
        : "";
    const title = truncate(t.title, Math.max(16, innerWidth - 42));
    const row = `${pointer} ${glyph} @${t.slug} — ${title} ${theme.muted}[${meta}${age ? ` · ${age}` : ""}]${theme.reset}${tags}`;
    lines.push(isSelected && focused ? `${theme.bold}${row}${theme.reset}` : row);

    // Show inline quick-action bar + context under the selected thread
    if (isSelected) {
      const actions = actionsForThread(spec, t);
      if (focused) {
        const muxBackend = t.mux?.backend ?? (t.rex.blockId ? "rex" : undefined);
        const muxPane = t.mux?.paneId ?? t.rex.blockId;
        const coords = [
          t.orb.branch ? `branch:${t.orb.branch}` : undefined,
          muxPane ? `${muxBackend ?? "mux"}:${muxPane}` : undefined,
          `${t.events.length} event${t.events.length === 1 ? "" : "s"}`,
        ]
          .filter(Boolean)
          .join(" · ");
        if (coords) {
          lines.push(
            `      ${theme.muted}${coords} · ${truncate(t.orb.cwd, innerWidth - 28)}${theme.reset}`,
          );
        }
        lines.push(`      ${formatQuickActionStrip(actions, theme)}`);
      } else {
        const compact = actions
          .slice(0, 4)
          .map((a) => `[${a.key}] ${a.label}`)
          .join("  ");
        lines.push(`      ${theme.muted}Quick (Tab): ${compact}${theme.reset}`);
      }
    }
  });

  if (state.threads.length > limit) {
    lines.push(`  ${theme.muted}…and ${state.threads.length - limit} more thread(s)${theme.reset}`);
  }

  return lines;
};

/**
 * Render the unified Prompt + Threads Overview + Quick Actions TUI frame.
 */
export const renderFrame = (
  state: TuiState,
  spec: PromptTuiSpec,
  viewport: Viewport = { columns: 96, rows: 28 },
): string => {
  const theme = resolveTheme(spec);
  const innerWidth = Math.max(48, Math.min(viewport.columns - 4, 108));
  const divider = `${theme.border}${"─".repeat(innerWidth)}${theme.reset}`;
  const lines: string[] = [];

  // Header bar with live thread counts
  const tab = (id: TuiMode, label: string) =>
    state.mode === id || (state.mode === "actions" && id === "threads")
      ? `${theme.accent}${theme.bold}[${label}]${theme.reset}`
      : `${theme.muted} ${label} ${theme.reset}`;
  const tabs = [
    tab("capture", "Prompt"),
    tab("threads", `Threads (${state.threads.length})`),
    tab("playbooks", `Playbooks (${state.playbooks.length})`),
  ].join(" ");

  lines.push(
    `${theme.bold}${theme.accent}◉ ${spec.title}${theme.reset}${spec.subtitle ? ` ${theme.muted}— ${spec.subtitle}${theme.reset}` : ""}   ${formatThreadSummaryCounts(state.threads, theme)}`,
  );
  lines.push(tabs);

  if (spec.widgets?.header) {
    lines.push(...spec.widgets.header(state, viewport));
  }
  lines.push(divider);

  // Always show the New Prompt composer at top (unless inside clarify/playbooks full view)
  if (state.mode === "clarify" && state.clarification) {
    lines.push(
      `${theme.warning}${theme.bold}? ${state.clarification.decision.question}${theme.reset}`,
    );
    lines.push(
      `${theme.muted}  Thought: "${truncate(state.clarification.thought.raw, innerWidth - 12)}"${theme.reset}`,
    );
    lines.push("");
    state.clarification.decision.options.forEach((opt, idx) => {
      const selected = idx === state.selectedIndex;
      const prefix = selected ? `${theme.accent}▸${theme.reset}` : " ";
      const row = `${idx + 1}. ${opt.label}${opt.detail ? ` — ${opt.detail}` : ""}`;
      lines.push(
        selected
          ? `${prefix} ${theme.highlight} ${truncate(row, innerWidth - 4)} ${theme.reset}`
          : `${prefix} ${truncate(row, innerWidth - 2)}`,
      );
    });
  } else if (state.mode === "playbooks") {
    lines.push(
      `${theme.accent}${theme.bold}PLAYBOOKS${theme.reset} ${theme.muted}— Enter to compose with playbook${theme.reset}`,
    );
    state.playbooks.forEach((pb, idx) => {
      const selected = idx === state.selectedIndex;
      const prefix = selected ? `${theme.accent}▸${theme.reset}` : " ";
      const triggers = [
        ...(pb.triggers?.tags?.map((t) => `#${t}`) ?? []),
        ...(pb.triggers?.commands?.map((c) => `/${c}`) ?? []),
      ].join(" ");
      const row = `/${pb.id} — ${pb.title} ${theme.muted}${pb.description}${triggers ? ` (${triggers})` : ""}${theme.reset}`;
      lines.push(selected ? `${prefix} ${theme.bold}${row}${theme.reset}` : `${prefix} ${row}`);
    });
  } else {
    // Unified Dashboard: Prompt composer on top + Threads Overview below
    const promptFocused = state.mode === "capture";
    const symbol = spec.promptSymbol ?? "❯";
    const placeholder = spec.placeholder ?? "Start a new thought... (/playbook, @thread, #tag)";

    lines.push(
      promptFocused
        ? `${theme.accent}${theme.bold}NEW PROMPT${theme.reset}`
        : `${theme.muted}NEW PROMPT (press n or Tab to compose)${theme.reset}`,
    );

    const renderedInput =
      state.input.length === 0
        ? `${theme.muted}${placeholder}${theme.reset}`
        : promptFocused
          ? `${state.input.slice(0, state.cursor)}${theme.highlight}${state.input[state.cursor] ?? " "}${theme.reset}${state.input.slice(state.cursor + 1)}`
          : state.input;

    lines.push(
      `${promptFocused ? `${theme.accent}${theme.bold}` : theme.muted}${symbol}${theme.reset} ${renderedInput}`,
    );

    if ((spec.showLivePreview ?? true) && state.preview && state.input.trim().length > 0) {
      lines.push(`  ${formatDecisionPreview(state.preview, theme)}`);
    }

    const suggestions = computeSuggestions(state, spec);
    if (suggestions.length > 0) {
      lines.push("");
      suggestions.forEach((s, idx) => {
        const selected = idx === state.selectedIndex % suggestions.length;
        const mark = selected ? `${theme.accent}▸${theme.reset}` : " ";
        const detail = s.detail ? ` ${theme.muted}${s.detail}${theme.reset}` : "";
        lines.push(
          selected
            ? `  ${mark} ${theme.bold}${s.label}${theme.reset}${detail}`
            : `  ${mark} ${s.label}${detail}`,
        );
      });
    }

    if (spec.widgets?.belowInput) {
      lines.push(...spec.widgets.belowInput(state, viewport));
    }

    // Threads overview panel (always visible unless autocomplete dropdown is open)
    if ((spec.showThreadList ?? true) && suggestions.length === 0) {
      lines.push("");
      lines.push(
        ...renderThreadOverviewLines(
          state,
          spec,
          theme,
          innerWidth,
          state.mode === "threads" || state.mode === "actions",
        ),
      );
    }

    // Quick Actions Palette overlay for the selected thread
    if (state.mode === "actions") {
      const thread = currentThread(state);
      const actions = actionsForThread(spec, thread);
      if (thread && actions.length > 0) {
        lines.push("");
        lines.push(
          `${theme.accent}${theme.bold}QUICK ACTIONS for @${thread.slug}${theme.reset} ${theme.muted}(press key, 1-${actions.length}, or Enter)${theme.reset}`,
        );
        actions.forEach((act, idx) => {
          const selected = idx === state.selectedActionIndex % actions.length;
          const prefix = selected ? `${theme.accent}▸${theme.reset}` : " ";
          const desc = act.description ? ` — ${act.description}` : "";
          const row = `[${act.key}] ${act.label}${desc}`;
          lines.push(
            selected
              ? `  ${prefix} ${theme.highlight} ${truncate(row, innerWidth - 6)} ${theme.reset}`
              : `  ${prefix} ${truncate(row, innerWidth - 4)}`,
          );
        });
      }
    }

    // Peek drawer for captured Rex terminal output
    if (state.peek) {
      lines.push("");
      lines.push(
        `${theme.accent}${theme.bold}PEEK ${state.peek.title}${theme.reset} ${theme.muted}(Esc to close)${theme.reset}`,
      );
      const previewLines = state.peek.content.split(/\r?\n/).slice(-6);
      for (const pl of previewLines) {
        lines.push(`  ${theme.border}│${theme.reset} ${truncate(pl, innerWidth - 6)}`);
      }
    }
  }

  lines.push(divider);

  if (state.error) {
    lines.push(`${theme.error}✖ ${state.error}${theme.reset}`);
  } else if (state.lastOutcome) {
    lines.push(formatOutcomeBanner(state.lastOutcome, theme));
  } else if (state.statusMessage) {
    lines.push(`${theme.muted}${state.statusMessage}${theme.reset}`);
  }

  if (spec.widgets?.footer) {
    lines.push(...spec.widgets.footer(state, viewport));
  } else {
    const hints =
      state.mode === "clarify"
        ? "↑/↓ or 1-9 choose · Enter confirm · Esc cancel"
        : state.mode === "actions"
          ? "↑/↓ or hotkey run action · Enter confirm · Esc back"
          : state.mode === "threads"
            ? "↑/↓ select · Enter focus · . action menu · f/a/k/p/d/x quick actions · n new prompt · Tab switch"
            : state.mode === "playbooks"
              ? "↑/↓ move · Enter compose with playbook · Tab switch · Esc back"
              : "Enter triage · Tab threads/autocomplete · ↓ threads · /playbook @thread #tag · Esc quit";
    lines.push(`${theme.muted}${hints}${theme.reset}`);
  }

  return lines.join("\n");
};

const runCommandStep = (
  harness: Harness.HarnessShape,
  spec: PromptTuiSpec,
  state: TuiState,
  command: TuiCommand,
  outcomes: Harness.HarnessOutcome[],
): Effect.Effect<TuiState, HarnessError | TuiError> =>
  Effect.gen(function* () {
    switch (command._tag) {
      case "None":
      case "Quit":
        return state;

      case "RefreshThreads": {
        const threads = yield* harness.threads();
        return {
          ...state,
          threads,
          selectedThreadIndex:
            threads.length === 0 ? 0 : Math.min(state.selectedThreadIndex, threads.length - 1),
        };
      }

      case "Preview": {
        if (!(spec.showLivePreview ?? true) || state.input.trim().length === 0) {
          const { preview: _drop, ...rest } = state;
          return rest;
        }
        const preview = yield* Effect.catch(harness.preview(state.input, { origin: "tui" }), () =>
          Effect.succeed(undefined),
        );
        if (!preview) return state;
        return { ...state, preview };
      }

      case "Submit": {
        const outcome = yield* harness.submit(command.text, { origin: "tui" });
        outcomes.push(outcome);
        const threads = yield* harness.threads();
        if (outcome._tag === "NeedsClarification") {
          return {
            ...state,
            threads,
            mode: "clarify",
            selectedIndex: 0,
            clarification: { thought: outcome.thought, decision: outcome.decision },
            lastOutcome: outcome,
          };
        }
        const { preview: _p, clarification: _c, peek: _pk, ...rest } = state;
        return {
          ...rest,
          threads,
          selectedThreadIndex: 0,
          input: "",
          cursor: 0,
          lastOutcome: outcome,
          exited: spec.closeOnSubmit ?? true,
        };
      }

      case "ResolveClarification": {
        const outcome = yield* harness.resolve(command.thought, command.decision);
        outcomes.push(outcome);
        const threads = yield* harness.threads();
        const { preview: _p, clarification: _c, ...rest } = state;
        return {
          ...rest,
          mode: "capture",
          threads,
          selectedThreadIndex: 0,
          input: "",
          cursor: 0,
          selectedIndex: 0,
          lastOutcome: outcome,
          exited: spec.closeOnSubmit ?? true,
        };
      }

      case "FocusThread": {
        yield* harness.focusThread(command.threadId);
        return { ...state, exited: spec.closeOnSubmit ?? true };
      }

      case "RunThreadAction": {
        const thread = state.threads.find((t) => t.id === command.threadId);
        if (!thread) return state;
        const action = actionsForThread(spec, thread).find((a) => a.id === command.actionId);
        if (!action) return state;

        const result = yield* action.run({ thread, harness, state });
        switch (result._tag) {
          case "Notice": {
            const threads = result.refresh ? yield* harness.threads() : state.threads;
            const { lastOutcome: _lo, ...rest } = state;
            return {
              ...rest,
              threads,
              selectedThreadIndex:
                threads.length === 0 ? 0 : Math.min(state.selectedThreadIndex, threads.length - 1),
              statusMessage: result.message,
              exited: result.close ? (spec.closeOnSubmit ?? true) : false,
            };
          }
          case "PrefillPrompt": {
            const nextState: TuiState = {
              ...state,
              mode: "capture",
              input: result.text,
              cursor: result.text.length,
              selectedIndex: 0,
              ...(result.statusMessage !== undefined
                ? { statusMessage: result.statusMessage }
                : {}),
            };
            const preview = yield* Effect.catch(
              harness.preview(result.text, { origin: "tui" }),
              () => Effect.succeed(undefined),
            );
            return preview ? { ...nextState, preview } : nextState;
          }
          case "Peek": {
            return {
              ...state,
              peek: {
                threadId: thread.id,
                title: result.title,
                content: result.content,
              },
              statusMessage: `Peeking ${result.title}`,
            };
          }
          case "Done": {
            return { ...state, exited: result.close ?? false };
          }
        }
      }
    }
  });

/**
 * Deterministic in-memory TUI driver for headless testing and automation.
 */
export const makeMemoryRenderer = (
  scriptedKeys: readonly (KeyEvent | string)[],
  viewport: Viewport = { columns: 96, rows: 28 },
): TuiRendererShape => ({
  run: (harness, spec) =>
    Effect.gen(function* () {
      const threads = yield* harness.threads();
      let state = initialState(threads, harness.playbooks(), spec);
      const outcomes: Harness.HarnessOutcome[] = [];
      const frames: string[] = [renderFrame(state, spec, viewport)];

      const events: KeyEvent[] = scriptedKeys.flatMap((entry) =>
        typeof entry === "string" ? parseKeySequence(entry) : [entry],
      );

      for (const key of events) {
        if (state.exited) break;
        const stepped = reduce(state, key, spec);
        state = yield* runCommandStep(harness, spec, stepped.state, stepped.command, outcomes);
        frames.push(renderFrame(state, spec, viewport));
      }

      return { outcomes, finalState: state, frames };
    }),
});

export const memory = (scriptedKeys: readonly (KeyEvent | string)[], viewport?: Viewport) =>
  Layer.succeed(TuiRenderer, makeMemoryRenderer(scriptedKeys, viewport));

/**
 * Built-in zero-dependency raw ANSI/TTY renderer for running directly in a terminal or Rex floating layer.
 */
export const makeTerminalRenderer = (): TuiRendererShape => ({
  run: (harness, spec) =>
    Effect.scoped(
      Effect.gen(function* () {
        const stdin = process.stdin;
        const stdout = process.stdout;
        if (!stdin.isTTY || !stdout.isTTY) {
          return yield* Effect.fail(
            new TuiError({
              message: "Terminal TUI requires an interactive TTY (stdin/stdout is not a TTY).",
            }),
          );
        }

        const threads = yield* harness.threads();
        let state = initialState(threads, harness.playbooks(), spec);
        const outcomes: Harness.HarnessOutcome[] = [];
        const frames: string[] = [];

        const currentViewport = (): Viewport => ({
          columns: stdout.columns || 96,
          rows: stdout.rows || 28,
        });

        const draw = () => {
          const frame = renderFrame(state, spec, currentViewport());
          frames.push(frame);
          stdout.write(`\x1b[2J\x1b[H${frame}`);
        };

        // Acquire raw mode + alt-screen with guaranteed cleanup
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            stdin.setRawMode(true);
            stdin.resume();
            stdin.setEncoding("utf8");
            stdout.write("\x1b[?1049h\x1b[?25l");
          }),
          () =>
            Effect.sync(() => {
              stdout.write("\x1b[?25h\x1b[?1049l");
              if (stdin.isTTY) {
                stdin.setRawMode(false);
              }
              stdin.pause();
            }),
        );

        draw();

        yield* Effect.tryPromise({
          try: () =>
            new Promise<void>((resolve, reject) => {
              let queue: Promise<void> = Promise.resolve();

              const cleanupListeners = () => {
                stdin.off("data", onData);
                stdout.off("resize", onResize);
              };

              const onResize = () => draw();

              const onData = (chunk: string) => {
                const keys = parseKeySequence(chunk);
                queue = queue
                  .then(async () => {
                    for (const key of keys) {
                      if (state.exited) break;
                      const stepped = reduce(state, key, spec);
                      state = await Effect.runPromise(
                        runCommandStep(harness, spec, stepped.state, stepped.command, outcomes),
                      );
                      draw();
                      if (state.exited) {
                        cleanupListeners();
                        resolve();
                        return;
                      }
                    }
                  })
                  .catch((err) => {
                    cleanupListeners();
                    reject(err);
                  });
              };

              stdin.on("data", onData);
              stdout.on("resize", onResize);
            }),
          catch: (cause) =>
            new TuiError({ message: `Terminal TUI failed: ${String(cause)}`, cause }),
        });

        return { outcomes, finalState: state, frames };
      }),
    ),
});

export const terminal = Layer.sync(TuiRenderer, makeTerminalRenderer);

/**
 * Compile a `PromptTuiSpec` + `HarnessConfig` into a native Rex Lua `rex.ui.input` / `rex.ui.pick`
 * custom action config, so the same prompt experience works inside Rex's macOS/iOS command palette.
 */
export const toRexNativeConfig = (
  harness: Harness.HarnessShape,
  spec: PromptTuiSpec,
  options: {
    readonly key?: string;
    readonly actionName?: string;
    readonly command?: readonly string[];
  } = {},
): RexConfig.RexConfig =>
  RexConfig.thoughtLauncher({
    ...(options.key !== undefined ? { key: options.key } : {}),
    actionName: options.actionName ?? "thought_palette",
    title: spec.title,
    presentation: "native-palette",
    command: options.command ?? harness.config.cliCommand ?? ["effect-thought"],
    playbooks: harness.playbooks().map((p) => ({
      id: p.id,
      title: p.title,
      subtitle: p.description,
      ...(p.icon !== undefined ? { icon: p.icon } : {}),
    })),
  });

/** Run a `PromptTuiSpec` using the `TuiRenderer` service from the Effect environment. */
export const run = (
  harness: Harness.HarnessShape,
  spec: PromptTuiSpec,
): Effect.Effect<TuiSessionResult, TuiError | HarnessError, TuiRenderer> =>
  Effect.flatMap(TuiRenderer, (renderer) => renderer.run(harness, spec));
