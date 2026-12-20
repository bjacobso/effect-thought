import { spawn } from "node:child_process";
import { Context, Effect, Layer, Schema } from "effect";
import { TriageError } from "./Errors.js";
import * as Orb from "./Orb.js";
import * as Thought from "./Thought.js";
import type * as Thread from "./Thread.js";

export interface PlaybookSummary {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly triggers?: {
    readonly commands?: readonly string[];
    readonly tags?: readonly string[];
    readonly keywords?: readonly string[];
    readonly pattern?: RegExp;
  };
  readonly defaultOrb?: Orb.OrbSpec;
}

export const RouteToThreadDecision = Schema.Struct({
  _tag: Schema.Literal("RouteToThread"),
  threadId: Schema.NonEmptyString,
  confidence: Schema.Finite,
  reason: Schema.String,
  focus: Schema.Boolean,
  injectPrompt: Schema.Boolean,
  playbookOverride: Schema.optionalKey(Schema.String),
});
export type RouteToThreadDecision = typeof RouteToThreadDecision.Type;

export const StartNewThreadDecision = Schema.Struct({
  _tag: Schema.Literal("StartNewThread"),
  title: Schema.NonEmptyString,
  slug: Schema.NonEmptyString,
  playbook: Schema.NonEmptyString,
  orb: Orb.OrbSpec,
  tags: Schema.Array(Schema.String),
  confidence: Schema.Finite,
  reason: Schema.String,
});
export type StartNewThreadDecision = typeof StartNewThreadDecision.Type;

export const ForkThreadDecision = Schema.Struct({
  _tag: Schema.Literal("ForkThread"),
  sourceThreadId: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  slug: Schema.NonEmptyString,
  playbook: Schema.NonEmptyString,
  orb: Orb.OrbSpec,
  confidence: Schema.Finite,
  reason: Schema.String,
});
export type ForkThreadDecision = typeof ForkThreadDecision.Type;

export const RunPlaybookDecision = Schema.Struct({
  _tag: Schema.Literal("RunPlaybook"),
  playbook: Schema.NonEmptyString,
  params: Schema.Record(Schema.String, Schema.Unknown),
  confidence: Schema.Finite,
  reason: Schema.String,
});
export type RunPlaybookDecision = typeof RunPlaybookDecision.Type;

export const DeferDecision = Schema.Struct({
  _tag: Schema.Literal("Defer"),
  reason: Schema.String,
  tags: Schema.Array(Schema.String),
  confidence: Schema.Finite,
});
export type DeferDecision = typeof DeferDecision.Type;

export const ConcreteDecision = Schema.Union([
  RouteToThreadDecision,
  StartNewThreadDecision,
  ForkThreadDecision,
  RunPlaybookDecision,
  DeferDecision,
]);
export type ConcreteDecision = typeof ConcreteDecision.Type;

export const ClarificationOption = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  detail: Schema.optionalKey(Schema.String),
  decision: ConcreteDecision,
});
export type ClarificationOption = typeof ClarificationOption.Type;

export const ClarifyDecision = Schema.Struct({
  _tag: Schema.Literal("Clarify"),
  question: Schema.NonEmptyString,
  options: Schema.Array(ClarificationOption),
  confidence: Schema.Finite,
  reason: Schema.String,
});
export type ClarifyDecision = typeof ClarifyDecision.Type;

export const TriageDecision = Schema.Union([
  RouteToThreadDecision,
  StartNewThreadDecision,
  ForkThreadDecision,
  RunPlaybookDecision,
  ClarifyDecision,
  DeferDecision,
]);
export type TriageDecision = typeof TriageDecision.Type;

const decodeDecision = Schema.decodeUnknownSync(TriageDecision);

export interface TriageContext {
  readonly thought: Thought.Thought;
  readonly threads: readonly Thread.Thread[];
  readonly playbooks: readonly PlaybookSummary[];
  readonly defaultPlaybook: string;
  readonly defaultOrb?: Orb.OrbSpec;
  readonly activeSessionId?: string;
  readonly activeBlockId?: string;
}

export interface ThreadMatch {
  readonly thread: Thread.Thread;
  readonly score: number;
  readonly reasons: readonly string[];
}

export interface TriagerShape {
  readonly name: string;
  readonly triage: (ctx: TriageContext) => Effect.Effect<TriageDecision, TriageError>;
}

export class Triager extends Context.Service<Triager, TriagerShape>()("effect-thought/Triager") {}

export const layer = (triager: TriagerShape) => Layer.succeed(Triager, triager);

/**
 * Score all candidate threads against a thought using `@mentions`, `#tags`,
 * token overlap, working directory affinity, and recency.
 */
export const scoreThreads = (
  thought: Thought.Thought,
  threads: readonly Thread.Thread[],
): ThreadMatch[] => {
  const thoughtTokens = new Set(Thought.tokenize(thought.text));
  const thoughtTags = new Set(thought.tags.map((t) => t.toLowerCase()));
  const thoughtMentions = new Set(thought.mentions.map((m) => m.toLowerCase()));
  const nowMs = Date.now();

  const scored: ThreadMatch[] = [];
  for (const thread of threads) {
    if (thread.status === "archived") continue;
    let score = 0;
    const reasons: string[] = [];

    const slugLower = thread.slug.toLowerCase();
    const idLower = thread.id.toLowerCase();

    if (thoughtMentions.has(slugLower) || thoughtMentions.has(idLower)) {
      score += 0.95;
      reasons.push(`explicit @${thread.slug} mention`);
    } else {
      for (const mention of thoughtMentions) {
        if (slugLower.includes(mention) || thread.orb.name.toLowerCase() === mention) {
          score += 0.55;
          reasons.push(`mention @${mention} matched`);
          break;
        }
      }
    }

    const threadTags = new Set(thread.tags.map((t) => t.toLowerCase()));
    const sharedTags = [...thoughtTags].filter((t) => threadTags.has(t));
    if (sharedTags.length > 0) {
      const tagBoost = Math.min(0.45, sharedTags.length * 0.25);
      score += tagBoost;
      reasons.push(`shared tags: ${sharedTags.map((t) => `#${t}`).join(", ")}`);
    }

    const threadTokens = new Set(
      Thought.tokenize(`${thread.title} ${thread.summary} ${thread.slug} ${thread.tags.join(" ")}`),
    );
    if (thoughtTokens.size > 0 && threadTokens.size > 0) {
      let overlap = 0;
      for (const tok of thoughtTokens) {
        if (threadTokens.has(tok)) overlap += 1;
      }
      if (overlap > 0) {
        const unionSize = thoughtTokens.size + threadTokens.size - overlap;
        const jaccard = overlap / Math.max(1, unionSize);
        const containment = overlap / Math.max(1, thoughtTokens.size);
        const lexical = Math.min(0.6, jaccard * 0.5 + containment * 0.35);
        score += lexical;
        reasons.push(`${overlap} shared keyword${overlap === 1 ? "" : "s"}`);
      }
    }

    if (thought.cwd && thread.orb.cwd === thought.cwd) {
      score += 0.1;
      reasons.push("same cwd");
    }

    const updatedMs = Date.parse(thread.updatedAt);
    if (Number.isFinite(updatedMs)) {
      const ageHours = Math.max(0, (nowMs - updatedMs) / 3_600_000);
      if (ageHours < 4 && score > 0.15) {
        score += 0.08;
        reasons.push("recently active");
      }
    }

    const clamped = Number(Math.min(0.99, score).toFixed(3));
    if (clamped > 0) {
      scored.push({ thread, score: clamped, reasons });
    }
  }

  return scored.sort((a, b) => b.score - a.score);
};

/**
 * Pick the best matching playbook for a thought based on triggers (command, tags, keywords, regex).
 */
export const matchPlaybook = (
  thought: Thought.Thought,
  playbooks: readonly PlaybookSummary[],
  defaultPlaybook: string,
): {
  readonly playbook: PlaybookSummary | undefined;
  readonly score: number;
  readonly reason: string;
} => {
  const tokens = new Set(Thought.tokenize(thought.text));
  const tags = new Set(thought.tags.map((t) => t.toLowerCase()));
  const cmd = thought.command?.name.toLowerCase();

  let best: PlaybookSummary | undefined;
  let bestScore = 0;
  let bestReason = "default playbook";

  for (const pb of playbooks) {
    let score = 0;
    const reasons: string[] = [];

    if (
      cmd &&
      (pb.id.toLowerCase() === cmd || pb.triggers?.commands?.some((c) => c.toLowerCase() === cmd))
    ) {
      return { playbook: pb, score: 1, reason: `explicit /${cmd} command` };
    }

    if (pb.triggers?.tags) {
      const matched = pb.triggers.tags.filter((t) => tags.has(t.toLowerCase()));
      if (matched.length > 0) {
        score += 0.5 * matched.length;
        reasons.push(`tags ${matched.map((t) => `#${t}`).join(", ")}`);
      }
    }

    if (pb.triggers?.keywords) {
      const matched = pb.triggers.keywords.filter((k) => tokens.has(k.toLowerCase()));
      if (matched.length > 0) {
        score += Math.min(0.5, matched.length * 0.25);
        reasons.push(`keywords ${matched.join(", ")}`);
      }
    }

    if (pb.triggers?.pattern && pb.triggers.pattern.test(thought.text)) {
      score += 0.45;
      reasons.push("matched pattern");
    }

    if (score > bestScore) {
      best = pb;
      bestScore = score;
      bestReason = reasons.join("; ");
    }
  }

  if (best) {
    return { playbook: best, score: Math.min(0.98, bestScore), reason: bestReason };
  }

  const fallback = playbooks.find((p) => p.id === defaultPlaybook) ?? playbooks[0];
  return { playbook: fallback, score: 0.5, reason: "default playbook" };
};

const defaultOrbForContext = (
  ctx: TriageContext,
  playbook: PlaybookSummary | undefined,
  slug: string,
): Orb.OrbSpec => {
  const base =
    playbook?.defaultOrb ?? ctx.defaultOrb ?? Orb.localSpec(ctx.thought.cwd ?? process.cwd());
  return {
    ...base,
    name: base.name ?? slug,
    ...(base.cwd === undefined && ctx.thought.cwd !== undefined ? { cwd: ctx.thought.cwd } : {}),
  };
};

export interface HeuristicOptions {
  /** Minimum thread score to route into an existing thread. Defaults to `0.45`. */
  readonly attachThreshold?: number;
  /** Minimum margin over the runner-up thread to attach without clarifying. Defaults to `0.12`. */
  readonly ambiguityMargin?: number;
  /** When true, ambiguous top matches produce a `Clarify` decision. Defaults to `true`. */
  readonly clarifyOnAmbiguity?: boolean;
}

/**
 * Deterministic slash-command & heuristic triager.
 * Handles `/new`, `/attach`, `/fork`, `/defer`, `/<playbook-id>`, `#tags`, `@mentions`,
 * and lexical/context similarity across active threads.
 */
export const makeHeuristic = (options: HeuristicOptions = {}): TriagerShape => {
  const attachThreshold = options.attachThreshold ?? 0.45;
  const ambiguityMargin = options.ambiguityMargin ?? 0.12;
  const clarifyOnAmbiguity = options.clarifyOnAmbiguity ?? true;

  return {
    name: "heuristic",
    triage: (ctx) =>
      Effect.sync((): TriageDecision => {
        const { thought, threads, playbooks, defaultPlaybook } = ctx;
        const cmd = thought.command?.name.toLowerCase();
        const title = Thought.inferTitle(thought.text || thought.raw);
        const slug = Thought.slugify(title);
        const matchedPb = matchPlaybook(thought, playbooks, defaultPlaybook);
        const playbookId = matchedPb.playbook?.id ?? defaultPlaybook;
        const orb = defaultOrbForContext(ctx, matchedPb.playbook, slug);

        if (cmd === "defer" || cmd === "later" || cmd === "inbox") {
          return {
            _tag: "Defer",
            reason: `Explicit /${cmd} command`,
            tags: [...thought.tags],
            confidence: 1,
          };
        }

        if (cmd === "new" || cmd === "start") {
          return {
            _tag: "StartNewThread",
            title,
            slug,
            playbook: playbookId,
            orb,
            tags: [...thought.tags],
            confidence: 0.98,
            reason: `Explicit /${cmd} command (${matchedPb.reason})`,
          };
        }

        if (cmd === "attach" || cmd === "resume" || cmd === "thread") {
          const targetRef = thought.mentions[0] ?? thought.command?.args[0];
          const target = targetRef
            ? threads.find(
                (t) =>
                  t.slug.toLowerCase() === targetRef.toLowerCase() ||
                  t.id.toLowerCase() === targetRef.toLowerCase(),
              )
            : threads[0];
          if (target) {
            return {
              _tag: "RouteToThread",
              threadId: target.id,
              confidence: 0.99,
              reason: `Explicit /${cmd} to ${target.slug}`,
              focus: true,
              injectPrompt: thought.text.length > 0,
            };
          }
        }

        if (cmd === "fork") {
          const targetRef = thought.mentions[0] ?? thought.command?.args[0];
          const source = targetRef
            ? threads.find(
                (t) =>
                  t.slug.toLowerCase() === targetRef.toLowerCase() ||
                  t.id.toLowerCase() === targetRef.toLowerCase(),
              )
            : threads[0];
          if (source) {
            return {
              _tag: "ForkThread",
              sourceThreadId: source.id,
              title,
              slug,
              playbook: playbookId,
              orb: {
                ...orb,
                ...(source.orb.branch !== undefined ? { baseBranch: source.orb.branch } : {}),
              },
              confidence: 0.95,
              reason: `Explicit /fork from ${source.slug}`,
            };
          }
        }

        // Explicit /<playbook> command forces starting or running that playbook unless a thread was @mentioned
        const directPlaybook = cmd
          ? playbooks.find(
              (p) =>
                p.id.toLowerCase() === cmd ||
                p.triggers?.commands?.some((c) => c.toLowerCase() === cmd),
            )
          : undefined;

        const matches = scoreThreads(thought, threads);
        const top = matches[0];
        const runnerUp = matches[1];

        if (directPlaybook && thought.mentions.length === 0) {
          return {
            _tag: "StartNewThread",
            title,
            slug,
            playbook: directPlaybook.id,
            orb: defaultOrbForContext(ctx, directPlaybook, slug),
            tags: [...thought.tags],
            confidence: 0.96,
            reason: `Explicit /${cmd} playbook command`,
          };
        }

        if (top && top.score >= attachThreshold) {
          const isAmbiguous =
            clarifyOnAmbiguity &&
            runnerUp !== undefined &&
            runnerUp.score >= attachThreshold &&
            top.score - runnerUp.score < ambiguityMargin;

          if (isAmbiguous) {
            const newThreadOption: ClarificationOption = {
              id: "new",
              label: `Start new thread "${title}"`,
              detail: `playbook: ${playbookId}`,
              decision: {
                _tag: "StartNewThread",
                title,
                slug,
                playbook: playbookId,
                orb,
                tags: [...thought.tags],
                confidence: 0.7,
                reason: "User chose new thread",
              },
            };
            return {
              _tag: "Clarify",
              question: "Multiple active threads match this thought. Where should it go?",
              options: [
                ...matches.slice(0, 3).map((m) => ({
                  id: m.thread.id,
                  label: `Attach to ${m.thread.slug} — ${m.thread.title}`,
                  detail: `${Math.round(m.score * 100)}% (${m.reasons.join(", ")})`,
                  decision: {
                    _tag: "RouteToThread" as const,
                    threadId: m.thread.id,
                    confidence: m.score,
                    reason: m.reasons.join(", "),
                    focus: true,
                    injectPrompt: true,
                    ...(directPlaybook ? { playbookOverride: directPlaybook.id } : {}),
                  },
                })),
                newThreadOption,
              ],
              confidence: top.score,
              reason: `Ambiguous match between ${top.thread.slug} and ${runnerUp.thread.slug}`,
            };
          }

          return {
            _tag: "RouteToThread",
            threadId: top.thread.id,
            confidence: top.score,
            reason: `Matched ${top.thread.slug}: ${top.reasons.join(", ")}`,
            focus: true,
            injectPrompt: true,
            ...(directPlaybook ? { playbookOverride: directPlaybook.id } : {}),
          };
        }

        return {
          _tag: "StartNewThread",
          title,
          slug,
          playbook: playbookId,
          orb,
          tags: [...thought.tags],
          confidence: Number(Math.max(0.55, matchedPb.score).toFixed(3)),
          reason:
            top !== undefined
              ? `No thread above threshold (closest: ${top.thread.slug} at ${Math.round(top.score * 100)}%); using ${playbookId} (${matchedPb.reason})`
              : `No matching thread; starting new thread via ${playbookId} (${matchedPb.reason})`,
        };
      }),
  };
};

export const heuristic = (options: HeuristicOptions = {}) =>
  Layer.sync(Triager, () => makeHeuristic(options));

/**
 * Wrap any custom Effect classifier (for example an `@effect/ai`, Anthropic, OpenAI, or Gemini call)
 * as a `Triager` service.
 */
export const makeCustom = (
  name: string,
  classify: (ctx: TriageContext) => Effect.Effect<TriageDecision, TriageError>,
): TriagerShape => ({
  name,
  triage: classify,
});

export const custom = (
  name: string,
  classify: (ctx: TriageContext) => Effect.Effect<TriageDecision, TriageError>,
) => Layer.succeed(Triager, makeCustom(name, classify));

export interface CommandTriagerOptions {
  readonly name?: string;
  readonly cwd?: string;
  readonly env?: Record<string, string>;
  readonly timeoutMs?: number;
}

/**
 * Delegate triage to an external CLI command (e.g. an LLM wrapper script, `claude -p`, `codex`, etc.).
 * Writes serialized `TriageContext` JSON to stdin and validates stdout as a `TriageDecision`.
 */
export const makeCommand = (
  argv: readonly [string, ...string[]],
  options: CommandTriagerOptions = {},
): TriagerShape => ({
  name: options.name ?? `command:${argv[0]}`,
  triage: (ctx) =>
    Effect.tryPromise({
      try: async () => {
        const [cmd, ...args] = argv;
        const payload = JSON.stringify({
          thought: ctx.thought,
          threads: ctx.threads.map((t) => ({
            id: t.id,
            slug: t.slug,
            title: t.title,
            summary: t.summary,
            status: t.status,
            tags: t.tags,
            playbook: t.playbook,
            cwd: t.orb.cwd,
            updatedAt: t.updatedAt,
          })),
          playbooks: ctx.playbooks.map((p) => ({
            id: p.id,
            title: p.title,
            description: p.description,
          })),
          defaultPlaybook: ctx.defaultPlaybook,
        });

        const output = await new Promise<string>((resolve, reject) => {
          const child = spawn(cmd, args, {
            cwd: options.cwd,
            env: { ...process.env, ...options.env },
            stdio: ["pipe", "pipe", "pipe"],
          });
          let stdout = "";
          let stderr = "";
          const timer = options.timeoutMs
            ? setTimeout(() => {
                child.kill("SIGTERM");
                reject(new Error(`Triager timed out after ${options.timeoutMs}ms`));
              }, options.timeoutMs)
            : undefined;
          child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
          });
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("error", (err) => {
            if (timer) clearTimeout(timer);
            reject(err);
          });
          child.on("close", (code) => {
            if (timer) clearTimeout(timer);
            if (code === 0) resolve(stdout);
            else reject(new Error(stderr || `Triager exited with code ${code}`));
          });
          child.stdin.end(payload, "utf8");
        });

        return decodeDecision(JSON.parse(output.trim()));
      },
      catch: (cause) =>
        new TriageError({
          message: `Command triager failed: ${String(cause)}`,
          strategy: options.name ?? argv[0],
          cause,
        }),
    }),
});

export const command = (
  argv: readonly [string, ...string[]],
  options: CommandTriagerOptions = {},
) => Layer.succeed(Triager, makeCommand(argv, options));

/**
 * Chain multiple triagers with fallback semantics: if an earlier triager fails,
 * the next triager in the chain handles the thought.
 */
export const chain = (...triagers: readonly [TriagerShape, ...TriagerShape[]]): TriagerShape => ({
  name: `chain(${triagers.map((t) => t.name).join(" -> ")})`,
  triage: (ctx) => {
    let eff: Effect.Effect<TriageDecision, TriageError> = triagers[0].triage(ctx);
    for (let i = 1; i < triagers.length; i++) {
      const nextTriager = triagers[i]!;
      eff = Effect.catch(eff, () => nextTriager.triage(ctx));
    }
    return eff;
  },
});

/**
 * Enforce a minimum confidence threshold: any concrete decision below `minConfidence`
 * is converted into a `Clarify` decision so the TUI or Rex palette asks the user.
 */
export const withConfidenceFloor = (
  triager: TriagerShape,
  minConfidence: number,
): TriagerShape => ({
  name: `${triager.name}@>=${minConfidence}`,
  triage: (ctx) =>
    Effect.map(triager.triage(ctx), (decision): TriageDecision => {
      if (decision._tag === "Clarify" || decision.confidence >= minConfidence) {
        return decision;
      }
      const fallbackNew: ConcreteDecision = {
        _tag: "StartNewThread",
        title: Thought.inferTitle(ctx.thought.text || ctx.thought.raw),
        slug: Thought.slugify(ctx.thought.text || ctx.thought.raw),
        playbook: ctx.defaultPlaybook,
        orb: defaultOrbForContext(
          ctx,
          undefined,
          Thought.slugify(ctx.thought.text || ctx.thought.raw),
        ),
        tags: [...ctx.thought.tags],
        confidence: 1,
        reason: "Confirmed new thread",
      };
      const options: ClarificationOption[] = [
        {
          id: "proposed",
          label: `Proceed: ${decision._tag} (${decision.reason})`,
          detail: `${Math.round(decision.confidence * 100)}% confidence`,
          decision,
        },
      ];
      if (decision._tag !== "StartNewThread") {
        options.push({
          id: "new",
          label: `Start new thread instead`,
          detail: `playbook: ${ctx.defaultPlaybook}`,
          decision: fallbackNew,
        });
      }
      options.push({
        id: "defer",
        label: "Defer to inbox",
        decision: {
          _tag: "Defer",
          reason: "Deferred during clarification",
          tags: [...ctx.thought.tags],
          confidence: 1,
        },
      });
      return {
        _tag: "Clarify",
        question: `Low confidence (${Math.round(decision.confidence * 100)}%). Confirm how to handle this thought:`,
        options,
        confidence: decision.confidence,
        reason: `Below confidence floor ${minConfidence}: ${decision.reason}`,
      };
    }),
});
