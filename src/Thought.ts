import * as crypto from "node:crypto";
import { Schema } from "effect";

export const ThoughtOrigin = Schema.Literals(["tui", "rex-palette", "cli", "api", "event", "cron"]);
export type ThoughtOrigin = typeof ThoughtOrigin.Type;

export const Attachment = Schema.Struct({
  kind: Schema.Literals(["file", "url", "snippet", "selection", "pane-capture"]),
  label: Schema.String,
  value: Schema.String,
});
export type Attachment = typeof Attachment.Type;

export const ParsedCommand = Schema.Struct({
  name: Schema.NonEmptyString,
  args: Schema.Array(Schema.String),
});
export type ParsedCommand = typeof ParsedCommand.Type;

export const Thought = Schema.Struct({
  id: Schema.NonEmptyString,
  raw: Schema.String,
  text: Schema.String,
  command: Schema.optionalKey(ParsedCommand),
  tags: Schema.Array(Schema.String),
  mentions: Schema.Array(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  origin: ThoughtOrigin,
  attachments: Schema.Array(Attachment),
  createdAt: Schema.String,
  metadata: Schema.Record(Schema.String, Schema.Unknown),
});
export type Thought = typeof Thought.Type;

export interface ParseOptions {
  readonly id?: string;
  readonly cwd?: string;
  readonly origin?: ThoughtOrigin;
  readonly attachments?: readonly Attachment[];
  readonly createdAt?: string;
  readonly metadata?: Record<string, unknown>;
}

const SLASH_COMMAND_RE = /^\s*\/([a-zA-Z0-9][a-zA-Z0-9._-]*)(?:\s+(.*))?$/s;
const TAG_RE = /(?:^|\s)#([a-zA-Z0-9][a-zA-Z0-9/_-]*)/g;
const MENTION_RE = /(?:^|\s)@([a-zA-Z0-9][a-zA-Z0-9._:/-]*)/g;

const dedupe = (items: readonly string[]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const normalized = item.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(item);
    }
  }
  return out;
};

/** Generate a short Amp-inspired thought identifier (`th_...`). */
export const nextId = (): string => `th_${crypto.randomUUID().slice(0, 12)}`;

/** Turn free-form text into a clean URL/branch/Rex-safe slug. */
export const slugify = (input: string, maxLength = 42): string => {
  const cleaned = input
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, maxLength)
    .replaceAll(/-+$/g, "");
  return cleaned.length > 0 ? cleaned : "thought";
};

/** Derive a concise human-readable title from a thought body. */
export const inferTitle = (text: string, maxLength = 64): string => {
  const firstLine = text.trim().split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (firstLine.length === 0) return "Untitled thought";
  if (firstLine.length <= maxLength) return firstLine;
  return `${firstLine.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
};

/** Extract normalized search tokens from a thought for lightweight heuristic matching. */
export const tokenize = (input: string): string[] => {
  const stopWords = new Set([
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "by",
    "do",
    "for",
    "from",
    "in",
    "into",
    "is",
    "it",
    "me",
    "my",
    "of",
    "on",
    "or",
    "our",
    "please",
    "so",
    "that",
    "the",
    "this",
    "to",
    "up",
    "we",
    "with",
  ]);
  const matches = input.toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) ?? [];
  return dedupe(matches.filter((token) => token.length >= 2 && !stopWords.has(token)));
};

/**
 * Parse a raw prompt string into a structured `Thought`, extracting:
 * - leading `/command` directives (e.g. `/new`, `/attach`, `/bug-triage`)
 * - `#tags`
 * - `@mentions` (threads, repos, files, or orbs)
 */
export const parse = (raw: string, options: ParseOptions = {}): Thought => {
  const trimmed = raw.trim();
  let working = trimmed;
  let command: ParsedCommand | undefined;

  const cmdMatch = SLASH_COMMAND_RE.exec(working);
  if (cmdMatch?.[1]) {
    const cmdName = cmdMatch[1].toLowerCase();
    const rest = (cmdMatch[2] ?? "").trim();
    const parts = rest.length > 0 ? rest.split(/\s+/) : [];
    command = { name: cmdName, args: parts };
    working = rest;
  }

  const tags: string[] = [];
  for (const match of working.matchAll(TAG_RE)) {
    if (match[1]) tags.push(match[1]);
  }

  const mentions: string[] = [];
  for (const match of working.matchAll(MENTION_RE)) {
    if (match[1]) mentions.push(match[1]);
  }

  const cleanedText = working
    .replaceAll(TAG_RE, (m) => (m.startsWith(" ") || m.startsWith("\t") ? " " : ""))
    .replaceAll(MENTION_RE, (m) => (m.startsWith(" ") || m.startsWith("\t") ? " " : ""))
    .replaceAll(/[ \t]{2,}/g, " ")
    .trim();

  const base: Thought = {
    id: options.id ?? nextId(),
    raw: trimmed,
    text: cleanedText.length > 0 ? cleanedText : working,
    tags: dedupe(tags),
    mentions: dedupe(mentions),
    origin: options.origin ?? "tui",
    attachments: [...(options.attachments ?? [])],
    createdAt: options.createdAt ?? new Date().toISOString(),
    metadata: { ...options.metadata },
  };

  return {
    ...base,
    ...(command !== undefined ? { command } : {}),
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
  };
};

export const make = parse;
