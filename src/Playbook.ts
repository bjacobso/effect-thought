import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect } from "effect";
import * as Agent from "./Agent.js";
import { PlaybookError } from "./Errors.js";
import * as Orb from "./Orb.js";
import * as Rex from "./Rex.js";
import type { RexIcon } from "./RexConfig.js";
import * as RexLayout from "./RexLayout.js";
import type * as Thought from "./Thought.js";
import * as Thread from "./Thread.js";

const execFileAsync = promisify(execFile);

export interface PlaybookTriggers {
  readonly commands?: readonly string[];
  readonly tags?: readonly string[];
  readonly keywords?: readonly string[];
  readonly pattern?: RegExp;
}

export interface StepContext {
  readonly thought: Thought.Thought;
  readonly thread: Thread.Thread;
  readonly orb: Orb.Orb;
  readonly playbook: Playbook;
  readonly blocks: Record<string, string>;
  readonly sessionId?: string;
  readonly windowId?: string;
  readonly primaryBlockId?: string;
  readonly params: Record<string, unknown>;
}

export type PlaybookStep =
  | {
      readonly _tag: "OpenRexLayout";
      readonly name: string;
      readonly mode: "session" | "window" | "floating" | "split";
      readonly title?: string | ((ctx: StepContext) => string);
      readonly splitDirection?: "right" | "left" | "below" | "above";
      readonly layout: RexLayout.LayoutNode | ((ctx: StepContext) => RexLayout.LayoutNode);
    }
  | {
      readonly _tag: "LaunchAgent";
      readonly name: string;
      readonly agent?: Agent.AgentSpec;
      readonly blockLabel?: string;
      readonly prompt?: string | ((ctx: StepContext) => string);
      readonly resume?: boolean;
    }
  | {
      readonly _tag: "SendToBlock";
      readonly name: string;
      readonly blockLabel?: string;
      readonly text: string | ((ctx: StepContext) => string);
      readonly enter?: boolean;
    }
  | {
      readonly _tag: "FocusBlock";
      readonly name: string;
      readonly blockLabel?: string;
    }
  | {
      readonly _tag: "RunShell";
      readonly name: string;
      readonly command: readonly [string, ...string[]];
      readonly cwd?: string;
    }
  | {
      readonly _tag: "EffectStep";
      readonly name: string;
      readonly run: (
        ctx: StepContext,
      ) => Effect.Effect<Partial<StepContext> | void, PlaybookError, Rex.Rex | Orb.OrbProvider>;
    };

export interface Playbook {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly icon?: RexIcon;
  readonly triggers?: PlaybookTriggers;
  readonly defaultOrb?: Orb.OrbSpec;
  readonly defaultAgent?: Agent.AgentSpec;
  readonly steps: readonly PlaybookStep[];
  /** Optional custom steps when routing a follow-up thought into an already-running thread. */
  readonly onAttach?: readonly PlaybookStep[];
}

export interface StepTraceEntry {
  readonly name: string;
  readonly tag: PlaybookStep["_tag"];
  readonly durationMs: number;
}

export interface PlaybookRunResult {
  readonly thread: Thread.Thread;
  readonly orb: Orb.Orb;
  readonly blocks: Record<string, string>;
  readonly trace: readonly StepTraceEntry[];
}

export const define = (playbook: Playbook): Playbook => playbook;

export const openLayout = (options: {
  readonly name?: string;
  readonly mode: "session" | "window" | "floating" | "split";
  readonly title?: string | ((ctx: StepContext) => string);
  readonly splitDirection?: "right" | "left" | "below" | "above";
  readonly layout: RexLayout.LayoutNode | ((ctx: StepContext) => RexLayout.LayoutNode);
}): PlaybookStep => ({
  _tag: "OpenRexLayout",
  name: options.name ?? `open-${options.mode}`,
  mode: options.mode,
  ...(options.title !== undefined ? { title: options.title } : {}),
  ...(options.splitDirection !== undefined ? { splitDirection: options.splitDirection } : {}),
  layout: options.layout,
});

export const launchAgent = (
  options: {
    readonly name?: string;
    readonly agent?: Agent.AgentSpec;
    readonly blockLabel?: string;
    readonly prompt?: string | ((ctx: StepContext) => string);
    readonly resume?: boolean;
  } = {},
): PlaybookStep => ({
  _tag: "LaunchAgent",
  name: options.name ?? `launch-${options.agent?.id ?? "agent"}`,
  ...(options.agent !== undefined ? { agent: options.agent } : {}),
  ...(options.blockLabel !== undefined ? { blockLabel: options.blockLabel } : {}),
  ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
  ...(options.resume !== undefined ? { resume: options.resume } : {}),
});

export const sendToBlock = (options: {
  readonly name?: string;
  readonly blockLabel?: string;
  readonly text: string | ((ctx: StepContext) => string);
  readonly enter?: boolean;
}): PlaybookStep => ({
  _tag: "SendToBlock",
  name: options.name ?? `send-${options.blockLabel ?? "primary"}`,
  ...(options.blockLabel !== undefined ? { blockLabel: options.blockLabel } : {}),
  text: options.text,
  enter: options.enter ?? true,
});

export const focusBlock = (blockLabel?: string): PlaybookStep => ({
  _tag: "FocusBlock",
  name: `focus-${blockLabel ?? "primary"}`,
  ...(blockLabel !== undefined ? { blockLabel } : {}),
});

export const runShell = (
  name: string,
  command: readonly [string, ...string[]],
  cwd?: string,
): PlaybookStep => ({
  _tag: "RunShell",
  name,
  command,
  ...(cwd !== undefined ? { cwd } : {}),
});

export const effectStep = (
  name: string,
  run: (
    ctx: StepContext,
  ) => Effect.Effect<Partial<StepContext> | void, PlaybookError, Rex.Rex | Orb.OrbProvider>,
): PlaybookStep => ({
  _tag: "EffectStep",
  name,
  run,
});

const resolveValue = <T>(val: T | ((ctx: StepContext) => T), ctx: StepContext): T =>
  typeof val === "function" ? (val as (ctx: StepContext) => T)(ctx) : val;

const resolveBlockId = (ctx: StepContext, label?: string): string | undefined => {
  if (label && ctx.blocks[label]) return ctx.blocks[label];
  return ctx.primaryBlockId ?? ctx.thread.rex.blockId;
};

export interface ExecutePlaybookInput {
  readonly thought: Thought.Thought;
  readonly thread: Thread.Thread;
  readonly orb: Orb.Orb;
  readonly mode?: "start" | "attach";
  readonly params?: Record<string, unknown>;
}

/**
 * Execute a `Playbook`'s step pipeline against `Rex` and `OrbProvider`,
 * returning the updated `Thread` with live Rex coordinates and step trace.
 */
export const execute = (
  playbook: Playbook,
  input: ExecutePlaybookInput,
): Effect.Effect<PlaybookRunResult, PlaybookError, Rex.Rex | Orb.OrbProvider> =>
  Effect.gen(function* () {
    const rex = yield* Rex.Rex;
    const steps =
      input.mode === "attach" && playbook.onAttach
        ? playbook.onAttach
        : input.mode === "attach"
          ? [
              focusBlock(),
              sendToBlock({
                name: "inject-thought",
                text: (c) => c.thought.text,
                enter: true,
              }),
            ]
          : playbook.steps;

    let ctx: StepContext = {
      thought: input.thought,
      thread: input.thread,
      orb: input.orb,
      playbook,
      blocks: {},
      ...(input.thread.rex.sessionId !== undefined
        ? { sessionId: input.thread.rex.sessionId }
        : {}),
      ...(input.thread.rex.windowId !== undefined ? { windowId: input.thread.rex.windowId } : {}),
      ...(input.thread.rex.blockId !== undefined
        ? { primaryBlockId: input.thread.rex.blockId }
        : {}),
      params: { ...input.params },
    };

    const trace: StepTraceEntry[] = [];

    for (const step of steps) {
      const start = Date.now();
      const mapRexErr = (err: unknown) =>
        new PlaybookError({
          message: `Playbook "${playbook.id}" step "${step.name}" failed: ${String(err)}`,
          playbookId: playbook.id,
          step: step.name,
          cause: err,
        });

      switch (step._tag) {
        case "OpenRexLayout": {
          const rawLayout = resolveValue(step.layout, ctx);
          const layout = RexLayout.withDefaultCwd(rawLayout, ctx.orb.cwd);
          const title = step.title ? resolveValue(step.title, ctx) : ctx.thread.slug;
          const leafNodes = RexLayout.blocks(layout);
          const hostOpts = ctx.orb.host ? { host: ctx.orb.host } : {};

          if (step.mode === "session") {
            const firstLeaf = leafNodes[0];
            const session = yield* Effect.mapError(
              rex.newSession({
                name: title,
                cwd: firstLeaf?.cwd ?? ctx.orb.cwd,
                ...(firstLeaf?.command !== undefined ? { command: firstLeaf.command } : {}),
                ...hostOpts,
              }),
              mapRexErr,
            );
            const firstBlock = session.blocks[0];
            const nextBlocks = { ...ctx.blocks };
            if (firstBlock) {
              if (firstLeaf?.label) nextBlocks[firstLeaf.label] = firstBlock.id;
              nextBlocks["primary"] = firstBlock.id;
            }
            // Spawn any additional panes from the layout as splits inside the new session
            for (let i = 1; i < leafNodes.length; i++) {
              const leaf = leafNodes[i]!;
              const splitBlock = yield* Effect.mapError(
                rex.split({
                  session: session.id,
                  ...(firstBlock ? { blockId: firstBlock.id } : {}),
                  direction: i === 1 ? "right" : "below",
                  cwd: leaf.cwd ?? ctx.orb.cwd,
                  ...(leaf.command !== undefined ? { command: leaf.command } : {}),
                  ...hostOpts,
                }),
                mapRexErr,
              );
              if (leaf.label) nextBlocks[leaf.label] = splitBlock.id;
            }
            ctx = {
              ...ctx,
              sessionId: session.id,
              ...(session.activeWindowId !== undefined ? { windowId: session.activeWindowId } : {}),
              ...(firstBlock ? { primaryBlockId: firstBlock.id } : {}),
              blocks: nextBlocks,
            };
          } else if (step.mode === "window") {
            const win = yield* Effect.mapError(
              rex.newWindow({
                ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                title,
                layout,
                cwd: ctx.orb.cwd,
                ...hostOpts,
              }),
              mapRexErr,
            );
            const nextBlocks = { ...ctx.blocks };
            for (let i = 0; i < win.blockIds.length; i++) {
              const bid = win.blockIds[i]!;
              const label = leafNodes[i]?.label;
              if (label) nextBlocks[label] = bid;
            }
            const primary = win.focusedBlockId ?? win.blockIds[0];
            if (primary) nextBlocks["primary"] = primary;
            ctx = {
              ...ctx,
              sessionId: win.sessionId,
              windowId: win.id,
              ...(primary !== undefined ? { primaryBlockId: primary } : {}),
              blocks: nextBlocks,
            };
          } else if (step.mode === "floating") {
            const blk = yield* Effect.mapError(
              rex.newLayer({
                ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                title,
                layout,
                ...hostOpts,
              }),
              mapRexErr,
            );
            const nextBlocks: Record<string, string> = { ...ctx.blocks, primary: blk.id };
            if (leafNodes[0]?.label) nextBlocks[leafNodes[0].label] = blk.id;
            ctx = {
              ...ctx,
              sessionId: blk.sessionId,
              ...(blk.windowId !== undefined ? { windowId: blk.windowId } : {}),
              primaryBlockId: blk.id,
              blocks: nextBlocks,
            };
          } else {
            const firstLeaf = leafNodes[0];
            const blk = yield* Effect.mapError(
              rex.split({
                ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                ...(ctx.primaryBlockId !== undefined ? { blockId: ctx.primaryBlockId } : {}),
                direction: step.splitDirection ?? "right",
                cwd: firstLeaf?.cwd ?? ctx.orb.cwd,
                ...(firstLeaf?.command !== undefined ? { command: firstLeaf.command } : {}),
                ...hostOpts,
              }),
              mapRexErr,
            );
            const nextBlocks: Record<string, string> = { ...ctx.blocks, primary: blk.id };
            if (firstLeaf?.label) nextBlocks[firstLeaf.label] = blk.id;
            ctx = {
              ...ctx,
              sessionId: blk.sessionId,
              ...(blk.windowId !== undefined ? { windowId: blk.windowId } : {}),
              primaryBlockId: blk.id,
              blocks: nextBlocks,
            };
          }
          break;
        }

        case "LaunchAgent": {
          const spec = step.agent ?? playbook.defaultAgent ?? Agent.claude;
          const prompt = step.prompt ? resolveValue(step.prompt, ctx) : ctx.thought.text;
          const invocation = Agent.buildInvocation(spec, {
            prompt,
            threadId: ctx.thread.id,
            ...(step.resume !== undefined ? { resume: step.resume } : {}),
            env: ctx.orb.env,
          });
          const targetBlock = resolveBlockId(ctx, step.blockLabel ?? spec.id);
          if (targetBlock) {
            if (invocation.postLaunchInput) {
              yield* Effect.mapError(
                rex.send(targetBlock, invocation.postLaunchInput, {
                  ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                  ...(ctx.orb.host !== undefined ? { host: ctx.orb.host } : {}),
                  enter: true,
                }),
                mapRexErr,
              );
            } else if (invocation.initialInput) {
              yield* Effect.mapError(
                rex.send(targetBlock, invocation.initialInput.trimEnd(), {
                  ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                  ...(ctx.orb.host !== undefined ? { host: ctx.orb.host } : {}),
                  enter: true,
                }),
                mapRexErr,
              );
            }
          }
          break;
        }

        case "SendToBlock": {
          const targetBlock = resolveBlockId(ctx, step.blockLabel);
          if (targetBlock) {
            const text = resolveValue(step.text, ctx);
            if (text.length > 0) {
              yield* Effect.mapError(
                rex.send(targetBlock, text, {
                  ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                  ...(ctx.orb.host !== undefined ? { host: ctx.orb.host } : {}),
                  enter: step.enter ?? true,
                }),
                mapRexErr,
              );
            }
          }
          break;
        }

        case "FocusBlock": {
          const target = resolveBlockId(ctx, step.blockLabel) ?? ctx.windowId ?? ctx.sessionId;
          if (target) {
            yield* Effect.mapError(
              rex.focus(target, {
                ...(ctx.sessionId !== undefined ? { session: ctx.sessionId } : {}),
                ...(ctx.orb.host !== undefined ? { host: ctx.orb.host } : {}),
              }),
              mapRexErr,
            );
          }
          break;
        }

        case "RunShell": {
          const [cmd, ...args] = step.command;
          yield* Effect.tryPromise({
            try: () => execFileAsync(cmd, args, { cwd: step.cwd ?? ctx.orb.cwd }),
            catch: mapRexErr,
          });
          break;
        }

        case "EffectStep": {
          const patch = yield* step.run(ctx);
          if (patch) {
            ctx = { ...ctx, ...patch };
          }
          break;
        }
      }

      trace.push({
        name: step.name,
        tag: step._tag,
        durationMs: Date.now() - start,
      });
    }

    const updatedOrb: Orb.Orb = {
      ...ctx.orb,
      ...(ctx.sessionId !== undefined ? { rexSessionId: ctx.sessionId } : {}),
      lastActiveAt: new Date().toISOString(),
    };

    const updatedThread: Thread.Thread = {
      ...ctx.thread,
      orb: updatedOrb,
      playbook: playbook.id,
      ...(playbook.defaultAgent ? { agent: playbook.defaultAgent.id } : {}),
      rex: {
        ...ctx.thread.rex,
        ...(ctx.sessionId !== undefined ? { sessionId: ctx.sessionId } : {}),
        ...(ctx.windowId !== undefined ? { windowId: ctx.windowId } : {}),
        ...(ctx.primaryBlockId !== undefined ? { blockId: ctx.primaryBlockId } : {}),
        ...(updatedOrb.host !== undefined ? { host: updatedOrb.host } : {}),
      },
      events: [
        ...ctx.thread.events,
        Thread.makeEvent(
          "playbook",
          `Executed playbook ${playbook.id} (${input.mode ?? "start"})`,
          {
            thoughtId: input.thought.id,
            data: {
              playbookId: playbook.id,
              steps: trace.map((t) => t.name),
              blocks: ctx.blocks,
            },
          },
        ),
      ],
      updatedAt: new Date().toISOString(),
    };

    return {
      thread: updatedThread,
      orb: updatedOrb,
      blocks: ctx.blocks,
      trace,
    };
  });

export interface AgentWorkspacePresetOptions {
  readonly id?: string;
  readonly title?: string;
  readonly description?: string;
  readonly agent?: Agent.AgentSpec;
  readonly orb?: Orb.OrbSpec;
  readonly mode?: "session" | "window";
  readonly sidecarCommand?: readonly string[];
  readonly triggers?: PlaybookTriggers;
}

/**
 * Built-in ready-to-use playbooks modeled on Amp Orb workflows.
 */
export const presets = {
  /**
   * Provision an Orb workspace, open a Rex tab/session with an agent pane (70%) + shell/watch sidecar (30%),
   * launch the agent with the thought prompt, and focus the agent pane.
   */
  agentWorkspace: (options: AgentWorkspacePresetOptions = {}): Playbook => {
    const spec = options.agent ?? Agent.claude;
    return define({
      id: options.id ?? "agent-workspace",
      title: options.title ?? "Agent Workspace",
      description:
        options.description ??
        `Open an isolated ${spec.name} workspace with a companion shell pane`,
      icon: "code",
      triggers: options.triggers ?? {
        commands: ["work", "feature", "build"],
        tags: ["feature", "feat", "build", "work"],
        keywords: ["build", "implement", "refactor", "feature", "add", "create"],
      },
      ...(options.orb !== undefined ? { defaultOrb: options.orb } : {}),
      defaultAgent: spec,
      steps: [
        openLayout({
          name: "open-workspace",
          mode: options.mode ?? "window",
          title: (ctx) => ctx.thread.slug,
          layout: (ctx) =>
            RexLayout.horizontal(
              0.68,
              RexLayout.agent(spec, {
                label: "agent",
                prompt: ctx.thought.text,
                threadId: ctx.thread.id,
                cwd: ctx.orb.cwd,
              }),
              RexLayout.terminal({
                label: "sidecar",
                cwd: ctx.orb.cwd,
                ...(options.sidecarCommand !== undefined
                  ? { command: options.sidecarCommand }
                  : {}),
              }),
            ),
        }),
        launchAgent({ agent: spec, blockLabel: "agent" }),
        focusBlock("agent"),
      ],
    });
  },

  /**
   * Bug investigation & triage layout: Agent on the left, test runner top-right, logs bottom-right.
   */
  debugTriage: (
    options: {
      readonly id?: string;
      readonly agent?: Agent.AgentSpec;
      readonly testCommand?: readonly string[];
      readonly logCommand?: readonly string[];
      readonly orb?: Orb.OrbSpec;
    } = {},
  ): Playbook => {
    const spec = options.agent ?? Agent.claude;
    return define({
      id: options.id ?? "debug-triage",
      title: "Debug & Triage",
      description: "Three-pane debug orb: agent + test runner + live logs",
      icon: "terminal",
      triggers: {
        commands: ["debug", "bug", "fix"],
        tags: ["bug", "fix", "incident", "flaky", "triage"],
        keywords: ["bug", "fix", "flaky", "crash", "error", "broken", "fail", "failing", "debug"],
      },
      ...(options.orb !== undefined ? { defaultOrb: options.orb } : {}),
      defaultAgent: spec,
      steps: [
        openLayout({
          name: "open-debug-layout",
          mode: "window",
          title: (ctx) => `fix:${ctx.thread.slug}`,
          layout: (ctx) =>
            RexLayout.horizontal(
              0.6,
              RexLayout.agent(spec, {
                label: "agent",
                prompt: ctx.thought.text,
                threadId: ctx.thread.id,
                cwd: ctx.orb.cwd,
              }),
              RexLayout.vertical(
                0.5,
                RexLayout.terminal({
                  label: "tests",
                  cwd: ctx.orb.cwd,
                  ...(options.testCommand !== undefined ? { command: options.testCommand } : {}),
                }),
                RexLayout.terminal({
                  label: "logs",
                  cwd: ctx.orb.cwd,
                  ...(options.logCommand !== undefined ? { command: options.logCommand } : {}),
                }),
              ),
            ),
        }),
        launchAgent({ agent: spec, blockLabel: "agent" }),
        focusBlock("agent"),
      ],
    });
  },

  /**
   * Lightweight floating pane for quick one-off questions or exploratory thoughts.
   */
  quickAsk: (
    options: {
      readonly id?: string;
      readonly agent?: Agent.AgentSpec;
    } = {},
  ): Playbook => {
    const spec = options.agent ?? Agent.claude;
    return define({
      id: options.id ?? "quick-ask",
      title: "Quick Ask",
      description: "Open a lightweight floating pane for fast questions",
      icon: "star",
      triggers: {
        commands: ["ask", "quick", "q"],
        tags: ["ask", "question", "quick"],
        keywords: ["why", "how", "what", "explain", "check"],
      },
      defaultAgent: spec,
      steps: [
        openLayout({
          name: "open-floating-ask",
          mode: "floating",
          title: (ctx) => ctx.thread.title,
          layout: (ctx) =>
            RexLayout.agent(spec, {
              label: "agent",
              prompt: ctx.thought.text,
              threadId: ctx.thread.id,
              cwd: ctx.orb.cwd,
            }),
        }),
        launchAgent({ agent: spec, blockLabel: "agent" }),
        focusBlock("agent"),
      ],
    });
  },
} as const;
