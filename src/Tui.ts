import { Context, Effect, Layer } from "effect";
import type { HarnessError } from "./Errors.js";
import { TuiError } from "./Errors.js";
import type * as Harness from "./Harness.js";
import type * as Playbook from "./Playbook.js";
import * as RexConfig from "./RexConfig.js";
import type * as Thought from "./Thought.js";
import type * as Thread from "./Thread.js";
import type * as Triage from "./Triage.js";

export type TuiMode = "capture" | "threads" | "playbooks" | "clarify";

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

export interface TuiState {
  readonly mode: TuiMode;
  readonly input: string;
  readonly cursor: number;
  readonly history: readonly string[];
  readonly historyIndex: number;
  readonly selectedIndex: number;
  readonly threads: readonly Thread.Thread[];
  readonly playbooks: readonly Playbook.Playbook[];
  readonly preview?: Harness.PreviewResult;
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

/** Helper to define a custom prompt-input TUI specification with strong types. */
export const definePrompt = (spec: PromptTuiSpec): PromptTuiSpec => spec;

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

/**
 * Pure deterministic reducer for the custom prompt-input TUI.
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

  if (key.name === "escape") {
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

  // Tab handling: apply autocomplete suggestion in capture mode if present, else cycle tabs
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

  // Threads browser mode
  if (state.mode === "threads") {
    const len = state.threads.length;
    if (key.name === "up" || (key.ctrl && key.name === "p") || key.name === "k") {
      const next = len === 0 ? 0 : (state.selectedIndex - 1 + len) % len;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "down" || (key.ctrl && key.name === "n") || key.name === "j") {
      const next = len === 0 ? 0 : (state.selectedIndex + 1) % len;
      return { state: { ...state, selectedIndex: next }, command: { _tag: "None" } };
    }
    if (key.name === "return" && len > 0) {
      const thread = state.threads[state.selectedIndex % len]!;
      return {
        state: { ...state, statusMessage: `Focused thread ${thread.slug}` },
        command: { _tag: "FocusThread", threadId: thread.id },
      };
    }
    if (key.name === "a" && len > 0) {
      const thread = state.threads[state.selectedIndex % len]!;
      const nextInput = `@${thread.slug} `;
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

  // Capture mode editing & submission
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

/**
 * Render the TUI state into a clean ANSI terminal frame.
 */
export const renderFrame = (
  state: TuiState,
  spec: PromptTuiSpec,
  viewport: Viewport = { columns: 88, rows: 24 },
): string => {
  const theme = resolveTheme(spec);
  const innerWidth = Math.max(40, Math.min(viewport.columns - 4, 100));
  const divider = `${theme.border}${"─".repeat(innerWidth)}${theme.reset}`;
  const lines: string[] = [];

  // Title & mode tabs
  const tab = (id: TuiMode, label: string) =>
    state.mode === id
      ? `${theme.accent}${theme.bold}[${label}]${theme.reset}`
      : `${theme.muted} ${label} ${theme.reset}`;
  const tabs = [
    tab("capture", "Capture"),
    tab("threads", `Threads (${state.threads.length})`),
    tab("playbooks", `Playbooks (${state.playbooks.length})`),
  ].join(" ");

  lines.push(
    `${theme.bold}${theme.accent}◉ ${spec.title}${theme.reset}${spec.subtitle ? ` ${theme.muted}— ${spec.subtitle}${theme.reset}` : ""}`,
  );
  lines.push(tabs);

  if (spec.widgets?.header) {
    lines.push(...spec.widgets.header(state, viewport));
  }
  lines.push(divider);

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
  } else if (state.mode === "threads") {
    if (state.threads.length === 0) {
      lines.push(
        `${theme.muted}No active threads yet. Press Tab to capture a thought.${theme.reset}`,
      );
    } else {
      const limit = spec.maxVisibleThreads ?? 8;
      state.threads.slice(0, limit).forEach((t, idx) => {
        const selected = idx === state.selectedIndex;
        const prefix = selected ? `${theme.accent}▸${theme.reset}` : " ";
        const meta = `[${t.status}] ${t.playbook ?? "default"} · ${t.orb.kind}`;
        const label = `@${t.slug} — ${t.title}  ${theme.muted}${meta}${theme.reset}`;
        lines.push(
          selected ? `${prefix} ${theme.bold}${label}${theme.reset}` : `${prefix} ${label}`,
        );
      });
    }
  } else if (state.mode === "playbooks") {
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
    // Capture mode
    const symbol = spec.promptSymbol ?? "❯";
    const placeholder = spec.placeholder ?? "Start a thought... (/playbook, @thread, #tag)";
    const renderedInput =
      state.input.length === 0
        ? `${theme.muted}${placeholder}${theme.reset}`
        : `${state.input.slice(0, state.cursor)}${theme.highlight}${state.input[state.cursor] ?? " "}${theme.reset}${state.input.slice(state.cursor + 1)}`;

    lines.push(`${theme.accent}${theme.bold}${symbol}${theme.reset} ${renderedInput}`);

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

    if ((spec.showThreadList ?? true) && state.threads.length > 0 && suggestions.length === 0) {
      const limit = Math.min(spec.maxVisibleThreads ?? 4, state.threads.length);
      lines.push("");
      lines.push(`${theme.muted}Active threads:${theme.reset}`);
      for (const thread of state.threads.slice(0, limit)) {
        const tags =
          thread.tags.length > 0
            ? ` ${theme.muted}${thread.tags.map((t) => `#${t}`).join(" ")}${theme.reset}`
            : "";
        lines.push(
          `  ${theme.accent}•${theme.reset} @${thread.slug} ${theme.muted}— ${truncate(thread.title, innerWidth - 28)}${theme.reset}${tags}`,
        );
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
        : state.mode === "threads"
          ? "↑/↓ move · Enter focus in Rex · a attach thought · Tab switch · Esc back"
          : state.mode === "playbooks"
            ? "↑/↓ move · Enter compose with playbook · Tab switch · Esc back"
            : "Enter triage · Tab autocomplete/switch · /playbook @thread #tag · Esc quit";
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
): Effect.Effect<TuiState, HarnessError> =>
  Effect.gen(function* () {
    switch (command._tag) {
      case "None":
      case "Quit":
        return state;

      case "RefreshThreads": {
        const threads = yield* harness.threads();
        return { ...state, threads };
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
        const { preview: _p, clarification: _c, ...rest } = state;
        return {
          ...rest,
          threads,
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
    }
  });

/**
 * Deterministic in-memory TUI driver for headless testing and automation.
 */
export const makeMemoryRenderer = (
  scriptedKeys: readonly (KeyEvent | string)[],
  viewport: Viewport = { columns: 88, rows: 24 },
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
          columns: stdout.columns || 88,
          rows: stdout.rows || 24,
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
    command: options.command ?? harness.config.cliCommand ?? ["thought-harness"],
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
