import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Context, Effect, Layer } from "effect";
import * as Agent from "./Agent.js";
import { FormaError } from "./Errors.js";
import type * as Harness from "./Harness.js";
import * as Multiplexer from "./Multiplexer.js";
import * as Orb from "./Orb.js";
import * as Playbook from "./Playbook.js";
import * as RexLayout from "./RexLayout.js";
import type * as Thread from "./Thread.js";
import * as Tui from "./Tui.js";

export interface FormaDiagnostic {
  readonly severity: "error" | "warning";
  readonly code: string;
  readonly message: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface LiterateBlock {
  readonly language: "forma" | "lisp";
  readonly content: string;
  /** 1-based line number of the first line inside the fenced block in the source Markdown file. */
  readonly startLine: number;
  readonly endLine: number;
}

export interface MultiplexerIR {
  readonly kind: "Multiplexer";
  readonly name: string;
  readonly backend: "rex" | "herdr" | "tmux" | "memory";
  readonly host?: string;
  readonly session?: string;
}

export interface AgentIR {
  readonly kind: "Agent";
  readonly name: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly promptMode: Agent.PromptDeliveryMode;
  readonly promptFlag?: string;
  readonly resume?: readonly string[];
  readonly uuidPrefix?: string;
}

export interface OrbIR {
  readonly kind: "Orb";
  readonly name: string;
  readonly orbKind: Orb.OrbKind;
  readonly cwd?: string;
  readonly repo?: string;
  readonly host?: string;
  readonly branchPrefix?: string;
  readonly baseBranch?: string;
}

export type LayoutExprIR =
  | {
      readonly kind: "Pane";
      readonly label: string;
      readonly agent?: string;
      readonly command?: readonly string[];
      readonly cwd?: string;
    }
  | {
      readonly kind: "Horizontal";
      readonly ratio: number;
      readonly first: LayoutExprIR;
      readonly second: LayoutExprIR;
    }
  | {
      readonly kind: "Vertical";
      readonly ratio: number;
      readonly first: LayoutExprIR;
      readonly second: LayoutExprIR;
    };

export interface PlaybookIR {
  readonly kind: "Playbook";
  readonly name: string;
  readonly doc: string;
  readonly orb?: string;
  readonly agent?: string;
  readonly mode: "session" | "window" | "floating" | "split";
  readonly triggers?: {
    readonly commands?: readonly string[];
    readonly tags?: readonly string[];
    readonly keywords?: readonly string[];
  };
  readonly panes: LayoutExprIR;
}

export interface QuickActionIR {
  readonly kind: "QuickAction";
  readonly name: string;
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly send?: string;
  readonly prefill?: string;
  readonly status?: Thread.ThreadStatus;
}

export interface TuiIR {
  readonly kind: "Tui";
  readonly name: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly placeholder?: string;
  readonly launcher?: {
    readonly key?: string;
    readonly presentation?: "floating" | "split" | "window" | "native-palette";
    readonly title?: string;
  };
  readonly livePreview?: boolean;
  readonly closeOnSubmit?: boolean;
  readonly quickActions?: readonly string[];
}

export interface HarnessIR {
  readonly kind: "Harness";
  readonly name: string;
  readonly title?: string;
  readonly multiplexer?: string;
  readonly defaultPlaybook: string;
  readonly playbooks: readonly string[];
  readonly tui?: string;
}

export interface HarnessDocumentIR {
  readonly file: string;
  readonly multiplexers: readonly MultiplexerIR[];
  readonly agents: readonly AgentIR[];
  readonly orbs: readonly OrbIR[];
  readonly playbooks: readonly PlaybookIR[];
  readonly quickActions: readonly QuickActionIR[];
  readonly tuis: readonly TuiIR[];
  readonly harnesses: readonly HarnessIR[];
}

export interface CompileResult {
  readonly ok: boolean;
  readonly document: HarnessDocumentIR;
  readonly diagnostics: readonly FormaDiagnostic[];
  readonly blocks: readonly LiterateBlock[];
}

export interface HydratedHarness {
  readonly file: string;
  readonly document: HarnessDocumentIR;
  readonly harnessConfig: Harness.HarnessConfig;
  readonly promptSpec: Tui.PromptTuiSpec;
  readonly muxBackend: "rex" | "herdr" | "tmux" | "memory";
  readonly muxLayer: Layer.Layer<Multiplexer.Multiplexer>;
  readonly orbLayer: Layer.Layer<Orb.OrbProvider>;
  readonly diagnostics: readonly FormaDiagnostic[];
}

export interface FormaCompilerShape {
  readonly name: string;
  readonly compile: (
    source: string,
    options?: { readonly file?: string; readonly isMarkdown?: boolean },
  ) => Effect.Effect<CompileResult, FormaError>;
}

export class FormaCompiler extends Context.Service<FormaCompiler, FormaCompilerShape>()(
  "effect-thought/FormaCompiler",
) {}

export const layer = (compiler: FormaCompilerShape) => Layer.succeed(FormaCompiler, compiler);

/** Forma RFC 0020 package manifest metadata for `preludes/harness.lisp`. */
export const formaManifest = {
  name: "effect-thought",
  version: "0.1.0",
  exports: {
    ".": "./preludes/harness.lisp",
  },
  prelude: "./preludes/harness.lisp",
} as const;

/** Resolve the bundled `preludes/harness.lisp` path on disk. */
export const preludePath = (): string =>
  path.resolve(import.meta.dirname, "..", "preludes", "harness.lisp");

/** Format diagnostics with exact `file:line:col` coordinates. */
export const formatDiagnostics = (diagnostics: readonly FormaDiagnostic[]): string =>
  diagnostics
    .map((d) => `${d.file}:${d.line}:${d.column} ${d.severity} [${d.code}]: ${d.message}`)
    .join("\n");

// ---------------------------------------------------------------------------
// 1. Literate Markdown Fence Extractor (Forma spec-compatible)
// ---------------------------------------------------------------------------

const OPT_OUT_TOKENS = new Set(["ignore", "no-check", "skip"]);

/**
 * Extract executable `forma` / `lisp` fenced code blocks from literate Markdown,
 * matching Forma's official rules (` ```forma `, ` ```lisp `, `~~~forma`, `~~~lisp`,
 * ignoring `ignore`/`no-check`/`skip` fences and all non-Forma blocks).
 */
export const extractLiterateForma = (markdown: string): readonly LiterateBlock[] => {
  const lines = markdown.split(/\r?\n/);
  const blocks: LiterateBlock[] = [];
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let activeLang: "forma" | "lisp" | undefined;
  let startLine = 0;
  let buf: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!inFence) {
      const open = /^\s*(`{3,}|~{3,})\s*(.*)$/.exec(line);
      if (open?.[1]) {
        inFence = true;
        fenceChar = open[1][0]!;
        fenceLen = open[1].length;
        const tokens = (open[2] ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
        const lang = tokens[0];
        const optedOut = tokens.slice(1).some((t) => OPT_OUT_TOKENS.has(t));
        if ((lang === "forma" || lang === "lisp") && !optedOut) {
          activeLang = lang;
          startLine = i + 2; // 1-based line number of first content line
          buf = [];
        } else {
          activeLang = undefined;
        }
      }
      continue;
    }

    const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
    if (closeRe.test(line)) {
      if (activeLang) {
        blocks.push({
          language: activeLang,
          content: buf.join("\n"),
          startLine,
          endLine: i,
        });
      }
      inFence = false;
      activeLang = undefined;
      buf = [];
    } else if (activeLang) {
      buf.push(line);
    }
  }

  return blocks;
};

// ---------------------------------------------------------------------------
// 2. Lossless S-Expression Reader with Exact Markdown Line/Column Spans
// ---------------------------------------------------------------------------

interface Span {
  readonly line: number;
  readonly column: number;
}

type SExpr =
  | { readonly _tag: "Sym"; readonly name: string; readonly span: Span }
  | { readonly _tag: "Kw"; readonly name: string; readonly span: Span }
  | { readonly _tag: "Str"; readonly value: string; readonly span: Span }
  | { readonly _tag: "Num"; readonly value: number; readonly span: Span }
  | { readonly _tag: "Bool"; readonly value: boolean; readonly span: Span }
  | { readonly _tag: "Nil"; readonly span: Span }
  | { readonly _tag: "List"; readonly items: readonly SExpr[]; readonly span: Span }
  | { readonly _tag: "Vec"; readonly items: readonly SExpr[]; readonly span: Span }
  | { readonly _tag: "Map"; readonly entries: readonly [SExpr, SExpr][]; readonly span: Span };

interface Token {
  readonly kind: "lparen" | "rparen" | "lbrack" | "rbrack" | "lbrace" | "rbrace" | "str" | "atom";
  readonly value: string;
  readonly span: Span;
}

const tokenizeSExpr = (
  source: string,
  baseLine: number,
  file: string,
  diagnostics: FormaDiagnostic[],
): Token[] => {
  const tokens: Token[] = [];
  let i = 0;
  let line = baseLine;
  let col = 1;

  const advance = () => {
    const ch = source[i]!;
    i += 1;
    if (ch === "\n") {
      line += 1;
      col = 1;
    } else {
      col += 1;
    }
    return ch;
  };

  while (i < source.length) {
    const ch = source[i]!;
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",") {
      advance();
      continue;
    }
    if (ch === ";") {
      while (i < source.length && source[i] !== "\n") advance();
      continue;
    }
    const span: Span = { line, column: col };
    if (ch === "(") {
      advance();
      tokens.push({ kind: "lparen", value: "(", span });
      continue;
    }
    if (ch === ")") {
      advance();
      tokens.push({ kind: "rparen", value: ")", span });
      continue;
    }
    if (ch === "[") {
      advance();
      tokens.push({ kind: "lbrack", value: "[", span });
      continue;
    }
    if (ch === "]") {
      advance();
      tokens.push({ kind: "rbrack", value: "]", span });
      continue;
    }
    if (ch === "{") {
      advance();
      tokens.push({ kind: "lbrace", value: "{", span });
      continue;
    }
    if (ch === "}") {
      advance();
      tokens.push({ kind: "rbrace", value: "}", span });
      continue;
    }
    if (ch === '"') {
      advance();
      let str = "";
      let closed = false;
      while (i < source.length) {
        const c = advance();
        if (c === '"') {
          closed = true;
          break;
        }
        if (c === "\\" && i < source.length) {
          const esc = advance();
          if (esc === "n") str += "\n";
          else if (esc === "r") str += "\r";
          else if (esc === "t") str += "\t";
          else str += esc;
        } else {
          str += c;
        }
      }
      if (!closed) {
        diagnostics.push({
          severity: "error",
          code: "forma/parse",
          message: "Unterminated string literal",
          file,
          line: span.line,
          column: span.column,
        });
      }
      tokens.push({ kind: "str", value: str, span });
      continue;
    }

    let atom = "";
    while (i < source.length) {
      const c = source[i]!;
      if (/[\s()[\]{}";,]/.test(c)) break;
      atom += advance();
    }
    if (atom.length > 0) {
      tokens.push({ kind: "atom", value: atom, span });
    }
  }
  return tokens;
};

const parseTokens = (
  tokens: readonly Token[],
  file: string,
  diagnostics: FormaDiagnostic[],
): SExpr[] => {
  let pos = 0;

  const parseOne = (): SExpr | undefined => {
    const tok = tokens[pos];
    if (!tok) return undefined;
    pos += 1;

    if (tok.kind === "str") {
      return { _tag: "Str", value: tok.value, span: tok.span };
    }
    if (tok.kind === "atom") {
      if (tok.value === "true") return { _tag: "Bool", value: true, span: tok.span };
      if (tok.value === "false") return { _tag: "Bool", value: false, span: tok.span };
      if (tok.value === "nil") return { _tag: "Nil", span: tok.span };
      if (tok.value.startsWith(":") && tok.value.length > 1) {
        return { _tag: "Kw", name: tok.value.slice(1), span: tok.span };
      }
      if (/^-?\d+(?:\.\d+)?$/.test(tok.value)) {
        return { _tag: "Num", value: Number(tok.value), span: tok.span };
      }
      return { _tag: "Sym", name: tok.value, span: tok.span };
    }

    if (tok.kind === "lparen") {
      const items: SExpr[] = [];
      while (pos < tokens.length && tokens[pos]?.kind !== "rparen") {
        const item = parseOne();
        if (item) items.push(item);
      }
      if (tokens[pos]?.kind !== "rparen") {
        diagnostics.push({
          severity: "error",
          code: "forma/parse",
          message: "Unclosed '(' list",
          file,
          line: tok.span.line,
          column: tok.span.column,
        });
      } else {
        pos += 1;
      }
      return { _tag: "List", items, span: tok.span };
    }

    if (tok.kind === "lbrack") {
      const items: SExpr[] = [];
      while (pos < tokens.length && tokens[pos]?.kind !== "rbrack") {
        const item = parseOne();
        if (item) items.push(item);
      }
      if (tokens[pos]?.kind !== "rbrack") {
        diagnostics.push({
          severity: "error",
          code: "forma/parse",
          message: "Unclosed '[' vector",
          file,
          line: tok.span.line,
          column: tok.span.column,
        });
      } else {
        pos += 1;
      }
      return { _tag: "Vec", items, span: tok.span };
    }

    if (tok.kind === "lbrace") {
      const entries: [SExpr, SExpr][] = [];
      while (pos < tokens.length && tokens[pos]?.kind !== "rbrace") {
        const k = parseOne();
        if (!k) break;
        if (tokens[pos]?.kind === "rbrace") {
          diagnostics.push({
            severity: "error",
            code: "forma/parse",
            message: "Map literal has an odd number of forms",
            file,
            line: k.span.line,
            column: k.span.column,
          });
          break;
        }
        const v = parseOne();
        if (!v) break;
        entries.push([k, v]);
      }
      if (tokens[pos]?.kind !== "rbrace") {
        diagnostics.push({
          severity: "error",
          code: "forma/parse",
          message: "Unclosed '{' map",
          file,
          line: tok.span.line,
          column: tok.span.column,
        });
      } else {
        pos += 1;
      }
      return { _tag: "Map", entries, span: tok.span };
    }

    diagnostics.push({
      severity: "error",
      code: "forma/parse",
      message: `Unexpected closing delimiter '${tok.value}'`,
      file,
      line: tok.span.line,
      column: tok.span.column,
    });
    return undefined;
  };

  const out: SExpr[] = [];
  while (pos < tokens.length) {
    const expr = parseOne();
    if (expr) out.push(expr);
  }
  return out;
};

// ---------------------------------------------------------------------------
// 3. Embedded Forma Elaborator & Reference Checker for `preludes/harness.lisp`
// ---------------------------------------------------------------------------

const extractKeywordOptions = (
  args: readonly SExpr[],
  file: string,
  diagnostics: FormaDiagnostic[],
): Map<string, SExpr> => {
  const opts = new Map<string, SExpr>();
  if (args.length === 1 && args[0]?._tag === "Map") {
    for (const [k, v] of args[0].entries) {
      const keyName = k._tag === "Kw" ? k.name : k._tag === "Sym" ? k.name : undefined;
      if (keyName) opts.set(keyName, v);
    }
    return opts;
  }
  for (let i = 0; i < args.length; i += 2) {
    const k = args[i]!;
    const v = args[i + 1];
    if (k._tag !== "Kw") {
      diagnostics.push({
        severity: "error",
        code: "forma/syntax",
        message: `Expected keyword option (e.g. :key value), got ${k._tag}`,
        file,
        line: k.span.line,
        column: k.span.column,
      });
      continue;
    }
    if (!v) {
      diagnostics.push({
        severity: "error",
        code: "forma/syntax",
        message: `Missing value for keyword :${k.name}`,
        file,
        line: k.span.line,
        column: k.span.column,
      });
      continue;
    }
    opts.set(k.name, v);
  }
  return opts;
};

const asStrVal = (expr: SExpr | undefined): string | undefined =>
  expr?._tag === "Str" ? expr.value : undefined;

const asSymName = (expr: SExpr | undefined): string | undefined =>
  expr?._tag === "Sym" ? expr.name : expr?._tag === "Kw" ? expr.name : undefined;

const asKwName = (expr: SExpr | undefined): string | undefined =>
  expr?._tag === "Kw" ? expr.name : undefined;

const asBoolVal = (expr: SExpr | undefined): boolean | undefined =>
  expr?._tag === "Bool" ? expr.value : undefined;

const asStringList = (expr: SExpr | undefined): string[] | undefined => {
  if (!expr || (expr._tag !== "Vec" && expr._tag !== "List")) return undefined;
  const out: string[] = [];
  for (const item of expr.items) {
    if (item._tag === "Str") out.push(item.value);
    else if (item._tag === "Sym" || item._tag === "Kw") out.push(item.name);
  }
  return out;
};

const asSymbolList = (
  expr: SExpr | undefined,
): { readonly name: string; readonly span: Span }[] | undefined => {
  if (!expr || (expr._tag !== "Vec" && expr._tag !== "List")) return undefined;
  const out: { readonly name: string; readonly span: Span }[] = [];
  for (const item of expr.items) {
    if (item._tag === "Sym" || item._tag === "Kw") {
      out.push({ name: item.name, span: item.span });
    }
  }
  return out;
};

const checkUnion = <T extends string>(
  expr: SExpr | undefined,
  allowed: readonly T[],
  field: string,
  file: string,
  diagnostics: FormaDiagnostic[],
  fallbackSpan: Span,
): T | undefined => {
  const val = asKwName(expr);
  if (val && (allowed as readonly string[]).includes(val)) {
    return val as T;
  }
  const span = expr?.span ?? fallbackSpan;
  diagnostics.push({
    severity: "error",
    code: "forma/type",
    message: `${field} must be one of ${allowed.map((a) => `:${a}`).join(", ")}`,
    file,
    line: span.line,
    column: span.column,
  });
  return undefined;
};

const parseLayoutExpr = (
  expr: SExpr | undefined,
  file: string,
  diagnostics: FormaDiagnostic[],
  fallbackSpan: Span,
  agentRefs: { readonly name: string; readonly span: Span }[],
): LayoutExprIR => {
  if (!expr || expr._tag !== "List" || expr.items.length === 0) {
    const span = expr?.span ?? fallbackSpan;
    diagnostics.push({
      severity: "error",
      code: "forma/layout",
      message:
        "Expected layout expression: (pane :label ...), (hsplit ratio a b), or (vsplit ratio a b)",
      file,
      line: span.line,
      column: span.column,
    });
    return { kind: "Pane", label: "agent" };
  }

  const head = expr.items[0]!;
  if (head._tag !== "Sym") {
    diagnostics.push({
      severity: "error",
      code: "forma/layout",
      message: "Layout expression must start with pane, hsplit, or vsplit",
      file,
      line: head.span.line,
      column: head.span.column,
    });
    return { kind: "Pane", label: "agent" };
  }

  if (head.name === "hsplit" || head.name === "vsplit") {
    const ratioExpr = expr.items[1];
    const ratio = ratioExpr?._tag === "Num" ? ratioExpr.value : 0.5;
    if (ratioExpr?._tag !== "Num") {
      diagnostics.push({
        severity: "error",
        code: "forma/layout",
        message: `${head.name} requires a numeric split ratio as its first argument`,
        file,
        line: (ratioExpr ?? head).span.line,
        column: (ratioExpr ?? head).span.column,
      });
    }
    const first = parseLayoutExpr(expr.items[2], file, diagnostics, expr.span, agentRefs);
    const second = parseLayoutExpr(expr.items[3], file, diagnostics, expr.span, agentRefs);
    return {
      kind: head.name === "hsplit" ? "Horizontal" : "Vertical",
      ratio,
      first,
      second,
    };
  }

  if (head.name === "pane") {
    const labelExpr = expr.items[1];
    const label = asSymName(labelExpr) ?? "pane";
    const opts = extractKeywordOptions(expr.items.slice(2), file, diagnostics);
    const agentExpr = opts.get("agent");
    const agentName = asSymName(agentExpr);
    if (agentName && agentExpr) {
      agentRefs.push({ name: agentName, span: agentExpr.span });
    }
    const command = asStringList(opts.get("command"));
    const cwd = asStrVal(opts.get("cwd"));
    return {
      kind: "Pane",
      label,
      ...(agentName !== undefined ? { agent: agentName } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(cwd !== undefined ? { cwd } : {}),
    };
  }

  diagnostics.push({
    severity: "error",
    code: "forma/layout",
    message: `Unknown layout form '${head.name}'; expected pane, hsplit, or vsplit`,
    file,
    line: head.span.line,
    column: head.span.column,
  });
  return { kind: "Pane", label: "agent" };
};

/**
 * Compile a literate Forma `harness.md` (or plain `.lisp`) document into typed
 * `HarnessDocumentIR` with exact `file:line:col` diagnostics.
 */
export const compileSource = (
  source: string,
  options: { readonly file?: string; readonly isMarkdown?: boolean } = {},
): CompileResult => {
  const file = options.file ?? "harness.md";
  const isMarkdown = options.isMarkdown ?? /\.(md|markdown)$/i.test(file);
  const diagnostics: FormaDiagnostic[] = [];

  const blocks: readonly LiterateBlock[] = isMarkdown
    ? extractLiterateForma(source)
    : [{ language: "forma", content: source, startLine: 1, endLine: source.split(/\r?\n/).length }];

  const forms: SExpr[] = [];
  for (const blk of blocks) {
    const tokens = tokenizeSExpr(blk.content, blk.startLine, file, diagnostics);
    forms.push(...parseTokens(tokens, file, diagnostics));
  }

  const multiplexers: MultiplexerIR[] = [];
  const agents: AgentIR[] = [];
  const orbs: OrbIR[] = [];
  const playbooks: PlaybookIR[] = [];
  const quickActions: QuickActionIR[] = [];
  const tuis: TuiIR[] = [];
  const harnesses: HarnessIR[] = [];

  const muxNames = new Set<string>();
  const agentNames = new Set<string>();
  const orbNames = new Set<string>();
  const playbookNames = new Set<string>();
  const actionNames = new Set<string>();
  const tuiNames = new Set<string>();

  const pendingRefs: {
    readonly kind: string;
    readonly target: Set<string>;
    readonly name: string;
    readonly span: Span;
  }[] = [];

  const registerDecl = (kind: string, set: Set<string>, name: string, span: Span) => {
    if (set.has(name)) {
      diagnostics.push({
        severity: "error",
        code: "forma/duplicate",
        message: `Duplicate ${kind} declaration '${name}'`,
        file,
        line: span.line,
        column: span.column,
      });
    } else {
      set.add(name);
    }
  };

  for (const form of forms) {
    if (form._tag !== "List" || form.items.length === 0) continue;
    const head = form.items[0]!;
    if (head._tag !== "Sym") continue;

    switch (head.name) {
      case "multiplexer": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "multiplexer requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        registerDecl("multiplexer", muxNames, name, nameExpr.span);
        const opts = extractKeywordOptions(form.items.slice(2), file, diagnostics);
        const backend =
          checkUnion(
            opts.get("backend"),
            ["rex", "herdr", "tmux", "memory"] as const,
            "backend",
            file,
            diagnostics,
            form.span,
          ) ?? "memory";
        const host = asStrVal(opts.get("host"));
        const session = asStrVal(opts.get("session"));
        multiplexers.push({
          kind: "Multiplexer",
          name,
          backend,
          ...(host !== undefined ? { host } : {}),
          ...(session !== undefined ? { session } : {}),
        });
        break;
      }

      case "agent": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "agent requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        registerDecl("agent", agentNames, name, nameExpr.span);
        const opts = extractKeywordOptions(form.items.slice(2), file, diagnostics);
        const command = asStrVal(opts.get("command"));
        if (!command) {
          diagnostics.push({
            severity: "error",
            code: "forma/type",
            message: `agent '${name}' requires :command String`,
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        const promptMode =
          checkUnion(
            opts.get("prompt-mode"),
            ["positional", "flag", "initial-input", "rex-input"] as const,
            "prompt-mode",
            file,
            diagnostics,
            form.span,
          ) ?? "positional";
        const args = asStringList(opts.get("args"));
        const promptFlag = asStrVal(opts.get("prompt-flag"));
        const resume = asStringList(opts.get("resume"));
        const uuidPrefix = asStrVal(opts.get("uuid-prefix"));
        agents.push({
          kind: "Agent",
          name,
          command,
          ...(args !== undefined ? { args } : {}),
          promptMode,
          ...(promptFlag !== undefined ? { promptFlag } : {}),
          ...(resume !== undefined ? { resume } : {}),
          ...(uuidPrefix !== undefined ? { uuidPrefix } : {}),
        });
        break;
      }

      case "orb": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "orb requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        registerDecl("orb", orbNames, name, nameExpr.span);
        const opts = extractKeywordOptions(form.items.slice(2), file, diagnostics);
        const orbKind =
          checkUnion(
            opts.get("kind"),
            ["local", "worktree", "rex-host", "sandbox", "custom"] as const,
            "kind",
            file,
            diagnostics,
            form.span,
          ) ?? "local";
        const cwd = asStrVal(opts.get("cwd"));
        const repo = asStrVal(opts.get("repo"));
        const host = asStrVal(opts.get("host"));
        const branchPrefix = asStrVal(opts.get("branch-prefix"));
        const baseBranch = asStrVal(opts.get("base-branch"));
        orbs.push({
          kind: "Orb",
          name,
          orbKind,
          ...(cwd !== undefined ? { cwd } : {}),
          ...(repo !== undefined ? { repo } : {}),
          ...(host !== undefined ? { host } : {}),
          ...(branchPrefix !== undefined ? { branchPrefix } : {}),
          ...(baseBranch !== undefined ? { baseBranch } : {}),
        });
        break;
      }

      case "playbook": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "playbook requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        registerDecl("playbook", playbookNames, name, nameExpr.span);
        const docExpr = form.items[2];
        const hasDoc = docExpr?._tag === "Str";
        const doc = hasDoc ? docExpr.value : name;
        const opts = extractKeywordOptions(form.items.slice(hasDoc ? 3 : 2), file, diagnostics);

        const orbExpr = opts.get("orb");
        const orbName = asSymName(orbExpr);
        if (orbName && orbExpr) {
          pendingRefs.push({ kind: "orb", target: orbNames, name: orbName, span: orbExpr.span });
        }

        const agentExpr = opts.get("agent");
        const agentName = asSymName(agentExpr);
        if (agentName && agentExpr) {
          pendingRefs.push({
            kind: "agent",
            target: agentNames,
            name: agentName,
            span: agentExpr.span,
          });
        }

        const mode =
          checkUnion(
            opts.get("mode"),
            ["session", "window", "floating", "split"] as const,
            "mode",
            file,
            diagnostics,
            form.span,
          ) ?? "window";

        let triggers: PlaybookIR["triggers"];
        const triggersExpr = opts.get("triggers");
        if (triggersExpr?._tag === "Map") {
          const tMap = extractKeywordOptions([triggersExpr], file, diagnostics);
          const commands = asStringList(tMap.get("commands"));
          const tags = asStringList(tMap.get("tags"));
          const keywords = asStringList(tMap.get("keywords"));
          triggers = {
            ...(commands !== undefined ? { commands } : {}),
            ...(tags !== undefined ? { tags } : {}),
            ...(keywords !== undefined ? { keywords } : {}),
          };
        }

        const paneAgentRefs: { readonly name: string; readonly span: Span }[] = [];
        const panesExpr = opts.get("panes") ?? opts.get("layout");
        const panes = parseLayoutExpr(panesExpr, file, diagnostics, form.span, paneAgentRefs);
        for (const ref of paneAgentRefs) {
          pendingRefs.push({ kind: "agent", target: agentNames, name: ref.name, span: ref.span });
        }

        playbooks.push({
          kind: "Playbook",
          name,
          doc,
          ...(orbName !== undefined ? { orb: orbName } : {}),
          ...(agentName !== undefined ? { agent: agentName } : {}),
          mode,
          ...(triggers !== undefined ? { triggers } : {}),
          panes,
        });
        break;
      }

      case "quick-action": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "quick-action requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        registerDecl("quick-action", actionNames, name, nameExpr.span);
        const opts = extractKeywordOptions(form.items.slice(2), file, diagnostics);
        const key = asStrVal(opts.get("key"));
        const label = asStrVal(opts.get("label"));
        if (!key || !label) {
          diagnostics.push({
            severity: "error",
            code: "forma/type",
            message: `quick-action '${name}' requires :key String and :label String`,
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        const description = asStrVal(opts.get("description"));
        const send = asStrVal(opts.get("send"));
        const prefill = asStrVal(opts.get("prefill"));
        const statusExpr = opts.get("status");
        const status = statusExpr
          ? checkUnion(
              statusExpr,
              ["active", "waiting", "idle", "done", "archived"] as const,
              "status",
              file,
              diagnostics,
              form.span,
            )
          : undefined;

        quickActions.push({
          kind: "QuickAction",
          name,
          key,
          label,
          ...(description !== undefined ? { description } : {}),
          ...(send !== undefined ? { send } : {}),
          ...(prefill !== undefined ? { prefill } : {}),
          ...(status !== undefined ? { status } : {}),
        });
        break;
      }

      case "tui": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "tui requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        registerDecl("tui", tuiNames, name, nameExpr.span);
        const opts = extractKeywordOptions(form.items.slice(2), file, diagnostics);
        const title = asStrVal(opts.get("title")) ?? name;
        const subtitle = asStrVal(opts.get("subtitle"));
        const placeholder = asStrVal(opts.get("placeholder"));
        const livePreview = asBoolVal(opts.get("live-preview"));
        const closeOnSubmit = asBoolVal(opts.get("close-on-submit"));

        let launcher: TuiIR["launcher"];
        const launcherExpr = opts.get("launcher");
        if (launcherExpr?._tag === "Map") {
          const lMap = extractKeywordOptions([launcherExpr], file, diagnostics);
          const lKey = asStrVal(lMap.get("key"));
          const lTitle = asStrVal(lMap.get("title"));
          const presExpr = lMap.get("presentation");
          const presentation = presExpr
            ? checkUnion(
                presExpr,
                ["floating", "split", "window", "native-palette"] as const,
                "launcher.presentation",
                file,
                diagnostics,
                launcherExpr.span,
              )
            : undefined;
          launcher = {
            ...(lKey !== undefined ? { key: lKey } : {}),
            ...(lTitle !== undefined ? { title: lTitle } : {}),
            ...(presentation !== undefined ? { presentation } : {}),
          };
        }

        const qaRefs = asSymbolList(opts.get("quick-actions"));
        if (qaRefs) {
          for (const ref of qaRefs) {
            pendingRefs.push({
              kind: "quick-action",
              target: actionNames,
              name: ref.name,
              span: ref.span,
            });
          }
        }

        tuis.push({
          kind: "Tui",
          name,
          title,
          ...(subtitle !== undefined ? { subtitle } : {}),
          ...(placeholder !== undefined ? { placeholder } : {}),
          ...(launcher !== undefined ? { launcher } : {}),
          ...(livePreview !== undefined ? { livePreview } : {}),
          ...(closeOnSubmit !== undefined ? { closeOnSubmit } : {}),
          ...(qaRefs !== undefined ? { quickActions: qaRefs.map((r) => r.name) } : {}),
        });
        break;
      }

      case "harness": {
        const nameExpr = form.items[1];
        const name = asSymName(nameExpr);
        if (!name || !nameExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/syntax",
            message: "harness requires a declaration name",
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        const opts = extractKeywordOptions(form.items.slice(2), file, diagnostics);
        const title = asStrVal(opts.get("title"));

        const muxExpr = opts.get("multiplexer");
        const muxName = asSymName(muxExpr);
        if (muxName && muxExpr) {
          pendingRefs.push({
            kind: "multiplexer",
            target: muxNames,
            name: muxName,
            span: muxExpr.span,
          });
        }

        const defaultPbExpr = opts.get("default-playbook");
        const defaultPlaybook = asSymName(defaultPbExpr);
        if (!defaultPlaybook || !defaultPbExpr) {
          diagnostics.push({
            severity: "error",
            code: "forma/type",
            message: `harness '${name}' requires :default-playbook`,
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        pendingRefs.push({
          kind: "playbook",
          target: playbookNames,
          name: defaultPlaybook,
          span: defaultPbExpr.span,
        });

        const pbRefs = asSymbolList(opts.get("playbooks"));
        if (!pbRefs || pbRefs.length === 0) {
          diagnostics.push({
            severity: "error",
            code: "forma/type",
            message: `harness '${name}' requires a non-empty :playbooks [...] list`,
            file,
            line: form.span.line,
            column: form.span.column,
          });
          break;
        }
        for (const ref of pbRefs) {
          pendingRefs.push({
            kind: "playbook",
            target: playbookNames,
            name: ref.name,
            span: ref.span,
          });
        }

        const tuiExpr = opts.get("tui");
        const tuiName = asSymName(tuiExpr);
        if (tuiName && tuiExpr) {
          pendingRefs.push({ kind: "tui", target: tuiNames, name: tuiName, span: tuiExpr.span });
        }

        harnesses.push({
          kind: "Harness",
          name,
          ...(title !== undefined ? { title } : {}),
          ...(muxName !== undefined ? { multiplexer: muxName } : {}),
          defaultPlaybook,
          playbooks: pbRefs.map((r) => r.name),
          ...(tuiName !== undefined ? { tui: tuiName } : {}),
        });
        break;
      }

      default: {
        diagnostics.push({
          severity: "warning",
          code: "forma/unknown-form",
          message: `Unrecognized top-level form '${head.name}'`,
          file,
          line: head.span.line,
          column: head.span.column,
        });
      }
    }
  }

  // Validate all cross-declaration references
  for (const ref of pendingRefs) {
    if (!ref.target.has(ref.name)) {
      diagnostics.push({
        severity: "error",
        code: "forma/ref",
        message: `Unknown ${ref.kind} reference '${ref.name}'`,
        file,
        line: ref.span.line,
        column: ref.span.column,
      });
    }
  }

  return {
    ok: !diagnostics.some((d) => d.severity === "error"),
    document: {
      file,
      multiplexers,
      agents,
      orbs,
      playbooks,
      quickActions,
      tuis,
      harnesses,
    },
    diagnostics,
    blocks,
  };
};

export const makeEmbeddedCompiler = (): FormaCompilerShape => ({
  name: "embedded-forma",
  compile: (source, options) => Effect.sync(() => compileSource(source, options)),
});

export const embedded = Layer.sync(FormaCompiler, makeEmbeddedCompiler);

// ---------------------------------------------------------------------------
// 4. Hydration: Forma IR -> Live `effect-thought` Runtime Objects
// ---------------------------------------------------------------------------

const expandHome = (p: string, baseDir: string): string => {
  if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
  if (p === "~") return os.homedir();
  return path.isAbsolute(p) ? p : path.resolve(baseDir, p);
};

const hydrateAgent = (ir: AgentIR): Agent.AgentSpec =>
  Agent.custom({
    id: ir.name,
    name: ir.name,
    command: ir.command,
    ...(ir.args !== undefined ? { args: ir.args } : {}),
    promptMode: ir.promptMode,
    ...(ir.promptFlag !== undefined ? { promptFlag: ir.promptFlag } : {}),
    ...(ir.resume !== undefined ? { resumeArgs: [...ir.resume] } : {}),
    ...(ir.uuidPrefix !== undefined
      ? {
          resumeRule: {
            name: ir.name,
            command: [
              ir.command,
              ...(ir.resume ?? []).map((a) => (a === "{{threadId}}" ? "{{uuid}}" : a)),
            ],
            uuidPrefix: ir.uuidPrefix,
          },
        }
      : { resumeRule: { name: ir.name } }),
  });

const hydrateOrbSpec = (ir: OrbIR, baseDir: string): Orb.OrbSpec => ({
  name: ir.name,
  kind: ir.orbKind,
  ...(ir.cwd !== undefined ? { cwd: expandHome(ir.cwd, baseDir) } : {}),
  ...(ir.repo !== undefined ? { repoRoot: expandHome(ir.repo, baseDir) } : {}),
  ...(ir.host !== undefined ? { host: ir.host } : {}),
  ...(ir.baseBranch !== undefined ? { baseBranch: ir.baseBranch } : {}),
});

const hydrateLayout = (
  expr: LayoutExprIR,
  agentMap: ReadonlyMap<string, Agent.AgentSpec>,
  ctx: Playbook.StepContext,
): RexLayout.LayoutNode => {
  switch (expr.kind) {
    case "Pane": {
      if (expr.agent) {
        const spec = agentMap.get(expr.agent) ?? Agent.claude;
        return RexLayout.agent(spec, {
          label: expr.label,
          prompt: ctx.thought.text,
          threadId: ctx.thread.id,
          cwd: expr.cwd ?? ctx.orb.cwd,
        });
      }
      return RexLayout.terminal({
        label: expr.label,
        cwd: expr.cwd ?? ctx.orb.cwd,
        ...(expr.command !== undefined ? { command: expr.command } : {}),
      });
    }
    case "Horizontal":
      return RexLayout.horizontal(
        expr.ratio,
        hydrateLayout(expr.first, agentMap, ctx),
        hydrateLayout(expr.second, agentMap, ctx),
      );
    case "Vertical":
      return RexLayout.vertical(
        expr.ratio,
        hydrateLayout(expr.first, agentMap, ctx),
        hydrateLayout(expr.second, agentMap, ctx),
      );
  }
};

const hydrateQuickAction = (ir: QuickActionIR): Tui.ThreadQuickAction =>
  Tui.threadAction({
    id: ir.name,
    key: ir.key,
    label: ir.label,
    ...(ir.description !== undefined ? { description: ir.description } : {}),
    run: ({ thread, harness }) => {
      if (ir.send !== undefined) {
        const text = ir.send
          .replaceAll("{{slug}}", thread.slug)
          .replaceAll("{{threadId}}", thread.id)
          .replaceAll("{{branch}}", thread.orb.branch ?? "");
        return Effect.map(harness.sendToThread(thread.id, text, { enter: true }), () => ({
          _tag: "Notice" as const,
          message: `Ran ${ir.label} on @${thread.slug}`,
        }));
      }
      if (ir.prefill !== undefined) {
        const text = ir.prefill
          .replaceAll("{{slug}}", thread.slug)
          .replaceAll("{{threadId}}", thread.id);
        return Effect.succeed({
          _tag: "PrefillPrompt" as const,
          text,
          statusMessage: `${ir.label} for @${thread.slug}`,
        });
      }
      if (ir.status !== undefined) {
        return Effect.map(harness.setThreadStatus(thread.id, ir.status), () => ({
          _tag: "Notice" as const,
          message: `Set @${thread.slug} to ${ir.status}`,
          refresh: true,
        }));
      }
      return Effect.succeed({
        _tag: "Notice" as const,
        message: `Triggered ${ir.label} on @${thread.slug}`,
      });
    },
  });

export interface HydrateOptions {
  readonly baseDir?: string;
  readonly cliCommand?: readonly string[];
  readonly overrideMux?: "rex" | "herdr" | "tmux" | "memory";
}

/**
 * Hydrate a compiled `HarnessDocumentIR` into live `HarnessConfig`, `PromptTuiSpec`,
 * `Multiplexer` layer, and `OrbProvider` layer.
 */
export const hydrate = (
  result: CompileResult,
  options: HydrateOptions = {},
): Effect.Effect<HydratedHarness, FormaError> =>
  Effect.suspend(() => {
    if (!result.ok) {
      return Effect.fail(
        new FormaError({
          message: `Failed to compile ${result.document.file}:\n${formatDiagnostics(result.diagnostics)}`,
          file: result.document.file,
          diagnostics: result.diagnostics,
        }),
      );
    }

    const doc = result.document;
    const baseDir = options.baseDir ?? path.dirname(path.resolve(doc.file));
    const agentMap = new Map<string, Agent.AgentSpec>(
      doc.agents.map((a) => [a.name, hydrateAgent(a)]),
    );
    const orbMap = new Map<string, Orb.OrbSpec>(
      doc.orbs.map((o) => [o.name, hydrateOrbSpec(o, baseDir)]),
    );
    const actionMap = new Map<string, Tui.ThreadQuickAction>(
      doc.quickActions.map((qa) => [qa.name, hydrateQuickAction(qa)]),
    );

    const playbookMap = new Map<string, Playbook.Playbook>();
    for (const pb of doc.playbooks) {
      const specAgent = pb.agent ? agentMap.get(pb.agent) : undefined;
      const specOrb = pb.orb ? orbMap.get(pb.orb) : undefined;
      const firstPaneLabel =
        pb.panes.kind === "Pane"
          ? pb.panes.label
          : pb.panes.first.kind === "Pane"
            ? pb.panes.first.label
            : "agent";

      playbookMap.set(
        pb.name,
        Playbook.define({
          id: pb.name,
          title: pb.name,
          description: pb.doc,
          ...(pb.triggers !== undefined ? { triggers: pb.triggers } : {}),
          ...(specOrb !== undefined ? { defaultOrb: specOrb } : {}),
          ...(specAgent !== undefined ? { defaultAgent: specAgent } : {}),
          steps: [
            Playbook.openLayout({
              name: `open-${pb.name}`,
              mode: pb.mode,
              title: (ctx) => ctx.thread.slug,
              layout: (ctx) => hydrateLayout(pb.panes, agentMap, ctx),
            }),
            ...(specAgent
              ? [Playbook.launchAgent({ agent: specAgent, blockLabel: firstPaneLabel })]
              : []),
            Playbook.focusBlock(firstPaneLabel),
          ],
        }),
      );
    }

    const selectedHarness = doc.harnesses[0];
    const selectedPlaybooks: Playbook.Playbook[] = selectedHarness
      ? selectedHarness.playbooks
          .map((id) => playbookMap.get(id))
          .filter((p): p is Playbook.Playbook => p !== undefined)
      : [...playbookMap.values()];

    if (selectedPlaybooks.length === 0) {
      return Effect.fail(
        new FormaError({
          message: `${doc.file} must declare at least one (playbook ...)`,
          file: doc.file,
        }),
      );
    }

    const tuiIr = selectedHarness?.tui
      ? doc.tuis.find((t) => t.name === selectedHarness.tui)
      : doc.tuis[0];
    const muxIr = selectedHarness?.multiplexer
      ? doc.multiplexers.find((m) => m.name === selectedHarness.multiplexer)
      : doc.multiplexers[0];

    const muxBackend = options.overrideMux ?? muxIr?.backend ?? "memory";
    const muxLayer: Layer.Layer<Multiplexer.Multiplexer> =
      muxBackend === "rex"
        ? Multiplexer.rex(muxIr?.host ? { defaultHost: muxIr.host } : {})
        : muxBackend === "herdr"
          ? Multiplexer.herdr({
              ...(muxIr?.host !== undefined ? { remote: muxIr.host } : {}),
              ...(muxIr?.session !== undefined ? { session: muxIr.session } : {}),
            })
          : muxBackend === "tmux"
            ? Multiplexer.tmux()
            : Multiplexer.memory();

    const firstWorktree = doc.orbs.find((o) => o.orbKind === "worktree");
    const orbLayer = Orb.routed(
      {
        local: Orb.makeLocalProvider(),
        worktree: Orb.makeWorktreeProvider(
          firstWorktree?.branchPrefix !== undefined
            ? { branchPrefix: firstWorktree.branchPrefix }
            : {},
        ),
      },
      Orb.makeLocalProvider(),
    );

    const extraThreadActions: Tui.ThreadQuickAction[] = tuiIr?.quickActions
      ? tuiIr.quickActions
          .map((id) => actionMap.get(id))
          .filter((a): a is Tui.ThreadQuickAction => a !== undefined)
      : [...actionMap.values()];

    const promptSpec = Tui.definePrompt({
      title: tuiIr?.title ?? selectedHarness?.title ?? "Thought Harness",
      ...(tuiIr?.subtitle !== undefined ? { subtitle: tuiIr.subtitle } : {}),
      ...(tuiIr?.placeholder !== undefined ? { placeholder: tuiIr.placeholder } : {}),
      showLivePreview: tuiIr?.livePreview ?? true,
      closeOnSubmit: tuiIr?.closeOnSubmit ?? false,
      showThreadList: true,
      extraThreadActions,
    });

    const [firstPb, ...restPbs] = selectedPlaybooks as [Playbook.Playbook, ...Playbook.Playbook[]];

    const harnessConfig: Harness.HarnessConfig = {
      name: selectedHarness?.title ?? selectedHarness?.name ?? "Thought Harness",
      playbooks: [firstPb, ...restPbs],
      defaultPlaybook: selectedHarness?.defaultPlaybook ?? firstPb.id,
      ...(options.cliCommand !== undefined ? { cliCommand: options.cliCommand } : {}),
      ...(tuiIr?.launcher !== undefined ? { launcher: tuiIr.launcher } : {}),
    };

    return Effect.succeed({
      file: doc.file,
      document: doc,
      harnessConfig,
      promptSpec,
      muxBackend,
      muxLayer,
      orbLayer,
      diagnostics: result.diagnostics,
    });
  });

/**
 * Load, check, and hydrate a literate `harness.md` (or `.lisp`) file from disk.
 */
export const loadFile = (
  filePath: string,
  options: HydrateOptions = {},
): Effect.Effect<HydratedHarness, FormaError, FormaCompiler> =>
  Effect.gen(function* () {
    const compiler = yield* FormaCompiler;
    const resolved = path.resolve(filePath);
    const source = yield* Effect.tryPromise({
      try: () => fs.readFile(resolved, "utf8"),
      catch: (cause) =>
        new FormaError({
          message: `Could not read ${resolved}: ${String(cause)}`,
          file: resolved,
          cause,
        }),
    });
    const compiled = yield* compiler.compile(source, { file: resolved });
    return yield* hydrate(compiled, {
      ...options,
      baseDir: options.baseDir ?? path.dirname(resolved),
    });
  });

/** Default search candidates for auto-discovering a literate Forma harness config. */
export const DEFAULT_CONFIG_FILENAMES = ["harness.md", "HARNESS.md", "harness.forma.md"] as const;

/**
 * Auto-discover a `harness.md` config in `cwd` (or `~/.config/effect-thought/harness.md`).
 */
export const discoverConfig = (cwd: string = process.cwd()): Effect.Effect<string | undefined> =>
  Effect.promise(async () => {
    const candidates = [
      ...DEFAULT_CONFIG_FILENAMES.map((name) => path.join(cwd, name)),
      path.join(os.homedir(), ".config", "effect-thought", "harness.md"),
    ];
    for (const candidate of candidates) {
      try {
        await fs.access(candidate);
        return candidate;
      } catch {
        // continue
      }
    }
    return undefined;
  });

/** Generate a clean starter literate `harness.md` document for `thought --init`. */
export const starterHarnessMarkdown = (
  options: { readonly backend?: "rex" | "herdr" | "tmux" | "memory" } = {},
): string => {
  const backend = options.backend ?? "herdr";
  return `---
id: harness
version: 0.1.0
---

# Thought Harness

Literate Forma configuration for \`effect-thought\`. Edit the prose freely;
executable \`\`\`forma\`\`\` blocks are type- and reference-checked via
\`thought --check\`.

## Multiplexer & Agents

\`\`\`forma
(multiplexer local
  :backend :${backend})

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
\`\`\`

## Orbs & Playbooks

\`\`\`forma
(orb workspace
  :kind :local
  :cwd ".")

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
  "Three-pane bug investigation orb: agent + tests + logs."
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
\`\`\`

## Quick Actions & Dashboard TUI

\`\`\`forma
(quick-action run-tests
  :key "t"
  :label "Tests"
  :description "Run pnpm test in this thread's pane"
  :send "pnpm test")

(tui dashboard
  :title "Thought Harness"
  :placeholder "Start a thought... (/feature-orb, /debug-triage, @thread, #tag)"
  :launcher {:key "cmd+shift+space" :presentation :floating}
  :live-preview true
  :close-on-submit false
  :quick-actions [run-tests])

(harness personal
  :title "Personal Thought Harness"
  :multiplexer local
  :default-playbook feature-orb
  :playbooks [feature-orb debug-triage quick-ask]
  :tui dashboard)
\`\`\`
`;
};
