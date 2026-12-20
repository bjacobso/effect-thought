import { Context, Effect, Layer } from "effect";
import type * as Agent from "./Agent.js";
import type { HarnessError } from "./Errors.js";
import { PlaybookError, ThreadStoreError } from "./Errors.js";
import * as Multiplexer from "./Multiplexer.js";
import * as Orb from "./Orb.js";
import * as Playbook from "./Playbook.js";
import * as Rex from "./Rex.js";
import * as RexConfig from "./RexConfig.js";
import * as Thought from "./Thought.js";
import * as Thread from "./Thread.js";
import * as Triage from "./Triage.js";

export interface HarnessConfig {
  readonly name: string;
  readonly playbooks: readonly [Playbook.Playbook, ...Playbook.Playbook[]];
  readonly defaultPlaybook?: string;
  readonly defaultOrb?: Orb.OrbSpec;
  /** Command argv used by generated Rex `init.lua` launchers to invoke your harness TUI/CLI. */
  readonly cliCommand?: readonly string[];
  /** Optional quick-open launcher settings merged into `compileRexConfig()`. */
  readonly launcher?: Omit<RexConfig.ThoughtLauncherOptions, "command" | "playbooks"> & {
    readonly command?: readonly string[];
  };
  /** Extra user Rex configuration merged into `compileRexConfig()`. */
  readonly rexConfig?: RexConfig.RexConfig;
}

export type HarnessOutcome =
  | {
      readonly _tag: "RoutedToThread";
      readonly thought: Thought.Thought;
      readonly decision: Triage.RouteToThreadDecision;
      readonly thread: Thread.Thread;
      readonly run: Playbook.PlaybookRunResult;
    }
  | {
      readonly _tag: "StartedThread";
      readonly thought: Thought.Thought;
      readonly decision: Triage.StartNewThreadDecision;
      readonly thread: Thread.Thread;
      readonly run: Playbook.PlaybookRunResult;
    }
  | {
      readonly _tag: "ForkedThread";
      readonly thought: Thought.Thought;
      readonly decision: Triage.ForkThreadDecision;
      readonly thread: Thread.Thread;
      readonly sourceThreadId: string;
      readonly run: Playbook.PlaybookRunResult;
    }
  | {
      readonly _tag: "RanPlaybook";
      readonly thought: Thought.Thought;
      readonly decision: Triage.RunPlaybookDecision;
      readonly thread: Thread.Thread;
      readonly run: Playbook.PlaybookRunResult;
    }
  | {
      readonly _tag: "NeedsClarification";
      readonly thought: Thought.Thought;
      readonly decision: Triage.ClarifyDecision;
    }
  | {
      readonly _tag: "Deferred";
      readonly thought: Thought.Thought;
      readonly decision: Triage.DeferDecision;
      readonly thread: Thread.Thread;
    };

export interface PreviewResult {
  readonly thought: Thought.Thought;
  readonly decision: Triage.TriageDecision;
  readonly topThreads: readonly Triage.ThreadMatch[];
}

export interface HarnessShape {
  readonly config: HarnessConfig;
  readonly backend: string;
  readonly playbooks: () => readonly Playbook.Playbook[];
  readonly threads: (
    filter?: Thread.ThreadFilter,
  ) => Effect.Effect<readonly Thread.Thread[], ThreadStoreError>;
  readonly preview: (
    input: string | Thought.Thought,
    options?: Thought.ParseOptions,
  ) => Effect.Effect<PreviewResult, HarnessError>;
  readonly submit: (
    input: string | Thought.Thought,
    options?: Thought.ParseOptions,
  ) => Effect.Effect<HarnessOutcome, HarnessError>;
  readonly resolve: (
    thought: Thought.Thought,
    decision: Triage.ConcreteDecision,
  ) => Effect.Effect<HarnessOutcome, HarnessError>;
  readonly focusThread: (threadId: string) => Effect.Effect<Thread.Thread, HarnessError>;
  readonly captureThread: (
    threadId: string,
    options?: { readonly trim?: boolean },
  ) => Effect.Effect<{ readonly thread: Thread.Thread; readonly output: string }, HarnessError>;
  readonly sendToThread: (
    threadId: string,
    text: string,
    options?: { readonly enter?: boolean; readonly focus?: boolean },
  ) => Effect.Effect<Thread.Thread, HarnessError>;
  readonly setThreadStatus: (
    threadId: string,
    status: Thread.ThreadStatus,
  ) => Effect.Effect<Thread.Thread, HarnessError>;
  readonly archiveThread: (threadId: string) => Effect.Effect<Thread.Thread, HarnessError>;
  readonly compileRexConfig: (overrides?: RexConfig.RexConfig) => RexConfig.RexConfig;
  readonly installRexConfig: (options?: {
    readonly path?: string;
    readonly reload?: boolean;
    readonly check?: boolean;
    readonly overrides?: RexConfig.RexConfig;
  }) => Effect.Effect<
    { readonly path: string; readonly lua: string; readonly checked: boolean },
    HarnessError
  >;
}

export class Harness extends Context.Service<Harness, HarnessShape>()("effect-thought/Harness") {}

const toPlaybookSummary = (p: Playbook.Playbook): Triage.PlaybookSummary => ({
  id: p.id,
  title: p.title,
  description: p.description,
  ...(p.triggers !== undefined ? { triggers: p.triggers } : {}),
  ...(p.defaultOrb !== undefined ? { defaultOrb: p.defaultOrb } : {}),
});

/**
 * Construct a live `HarnessShape` capturing its required Effect services
 * (`Triager`, `ThreadStore`, `OrbProvider`, and pluggable `Multiplexer`).
 */
export const make = (
  config: HarnessConfig,
): Effect.Effect<
  HarnessShape,
  never,
  Triage.Triager | Thread.ThreadStore | Orb.OrbProvider | Multiplexer.Multiplexer
> =>
  Effect.gen(function* () {
    const triager = yield* Triage.Triager;
    const threadStore = yield* Thread.ThreadStore;
    const orbProvider = yield* Orb.OrbProvider;
    const mux = yield* Multiplexer.Multiplexer;

    const defaultPlaybookId = config.defaultPlaybook ?? config.playbooks[0].id;
    const playbookMap = new Map<string, Playbook.Playbook>(config.playbooks.map((p) => [p.id, p]));

    const resolvePlaybook = (id: string): Effect.Effect<Playbook.Playbook, PlaybookError> => {
      const found = playbookMap.get(id) ?? playbookMap.get(defaultPlaybookId);
      return found
        ? Effect.succeed(found)
        : Effect.fail(new PlaybookError({ message: `Unknown playbook: ${id}`, playbookId: id }));
    };

    const providePlaybookEnv = <A, E>(
      eff: Effect.Effect<A, E, Multiplexer.Multiplexer | Orb.OrbProvider>,
    ): Effect.Effect<A, E> =>
      eff.pipe(
        Effect.provideService(Multiplexer.Multiplexer, mux),
        Effect.provideService(Orb.OrbProvider, orbProvider),
      );

    const normalizeThought = (
      input: string | Thought.Thought,
      options?: Thought.ParseOptions,
    ): Thought.Thought => (typeof input === "string" ? Thought.parse(input, options) : input);

    const executeDecision = (
      thought: Thought.Thought,
      decision: Triage.ConcreteDecision,
    ): Effect.Effect<HarnessOutcome, HarnessError> =>
      Effect.gen(function* () {
        switch (decision._tag) {
          case "RouteToThread": {
            const existing = yield* threadStore.get(decision.threadId);
            if (!existing) {
              return yield* Effect.fail(
                new ThreadStoreError({
                  message: `Triager selected missing thread ${decision.threadId}`,
                  threadId: decision.threadId,
                }),
              );
            }
            const wokeOrb = yield* orbProvider.wake(existing.orb);
            const playbook = yield* resolvePlaybook(
              decision.playbookOverride ?? existing.playbook ?? defaultPlaybookId,
            );

            const withEvents: Thread.Thread = {
              ...existing,
              orb: wokeOrb,
              status: "active",
              tags: [...new Set([...existing.tags, ...thought.tags])],
              events: [
                ...existing.events,
                Thread.makeEvent("thought", thought.raw, { thoughtId: thought.id }),
                Thread.makeEvent("triage", decision.reason, {
                  thoughtId: thought.id,
                  data: { confidence: decision.confidence, action: decision._tag },
                }),
              ],
            };

            const run = yield* providePlaybookEnv(
              Playbook.execute(playbook, {
                thought,
                thread: withEvents,
                orb: wokeOrb,
                mode: "attach",
              }),
            );
            const saved = yield* threadStore.save(run.thread);
            return {
              _tag: "RoutedToThread",
              thought,
              decision,
              thread: saved,
              run: { ...run, thread: saved },
            };
          }

          case "StartNewThread": {
            const playbook = yield* resolvePlaybook(decision.playbook);
            const provisionedOrb = yield* orbProvider.provision({
              ...decision.orb,
              name: decision.orb.name ?? decision.slug,
            });
            const created = Thread.make({
              slug: decision.slug,
              title: decision.title,
              summary: thought.text || decision.title,
              tags: [...new Set([...decision.tags, ...thought.tags])],
              orb: provisionedOrb,
              playbook: playbook.id,
              ...(playbook.defaultAgent ? { agent: playbook.defaultAgent.id } : {}),
              events: [
                Thread.makeEvent("thought", thought.raw, { thoughtId: thought.id }),
                Thread.makeEvent("triage", decision.reason, {
                  thoughtId: thought.id,
                  data: { confidence: decision.confidence, action: decision._tag },
                }),
              ],
            });
            const run = yield* providePlaybookEnv(
              Playbook.execute(playbook, {
                thought,
                thread: created,
                orb: provisionedOrb,
                mode: "start",
              }),
            );
            const saved = yield* threadStore.save(run.thread);
            return {
              _tag: "StartedThread",
              thought,
              decision,
              thread: saved,
              run: { ...run, thread: saved },
            };
          }

          case "ForkThread": {
            const source = yield* threadStore.get(decision.sourceThreadId);
            const playbook = yield* resolvePlaybook(decision.playbook);
            const provisionedOrb = yield* orbProvider.provision({
              ...decision.orb,
              name: decision.orb.name ?? decision.slug,
              ...(source?.orb.branch !== undefined && decision.orb.baseBranch === undefined
                ? { baseBranch: source.orb.branch }
                : {}),
            });
            const created = Thread.make({
              slug: decision.slug,
              title: decision.title,
              summary: thought.text || decision.title,
              tags: [...new Set([...(source?.tags ?? []), ...thought.tags])],
              orb: provisionedOrb,
              playbook: playbook.id,
              ...(playbook.defaultAgent ? { agent: playbook.defaultAgent.id } : {}),
              parentThreadId: decision.sourceThreadId,
              events: [
                Thread.makeEvent("fork", `Forked from ${source?.slug ?? decision.sourceThreadId}`, {
                  thoughtId: thought.id,
                  data: { sourceThreadId: decision.sourceThreadId },
                }),
                Thread.makeEvent("thought", thought.raw, { thoughtId: thought.id }),
              ],
            });
            const run = yield* providePlaybookEnv(
              Playbook.execute(playbook, {
                thought,
                thread: created,
                orb: provisionedOrb,
                mode: "start",
              }),
            );
            const saved = yield* threadStore.save(run.thread);
            return {
              _tag: "ForkedThread",
              thought,
              decision,
              thread: saved,
              sourceThreadId: decision.sourceThreadId,
              run: { ...run, thread: saved },
            };
          }

          case "RunPlaybook": {
            const playbook = yield* resolvePlaybook(decision.playbook);
            const slug = Thought.slugify(thought.text || playbook.id);
            const provisionedOrb = yield* orbProvider.provision(
              playbook.defaultOrb ??
                config.defaultOrb ??
                Orb.localSpec(thought.cwd ?? process.cwd(), { name: slug }),
            );
            const thread = Thread.make({
              slug,
              title: Thought.inferTitle(thought.text || playbook.title),
              orb: provisionedOrb,
              playbook: playbook.id,
              tags: [...thought.tags],
              events: [Thread.makeEvent("thought", thought.raw, { thoughtId: thought.id })],
            });
            const run = yield* providePlaybookEnv(
              Playbook.execute(playbook, {
                thought,
                thread,
                orb: provisionedOrb,
                mode: "start",
                params: decision.params,
              }),
            );
            const saved = yield* threadStore.save(run.thread);
            return {
              _tag: "RanPlaybook",
              thought,
              decision,
              thread: saved,
              run: { ...run, thread: saved },
            };
          }

          case "Defer": {
            const existingInbox = yield* threadStore.findBySlug("inbox");
            if (existingInbox) {
              const saved = yield* threadStore.appendEvent(
                existingInbox.id,
                Thread.makeEvent("thought", thought.raw, {
                  thoughtId: thought.id,
                  data: { deferred: true, reason: decision.reason, tags: decision.tags },
                }),
              );
              return { _tag: "Deferred", thought, decision, thread: saved };
            }
            const inboxOrb = yield* orbProvider.provision(
              Orb.localSpec(thought.cwd ?? process.cwd(), { name: "inbox" }),
            );
            const inboxThread = Thread.make({
              slug: "inbox",
              title: "Deferred Thoughts Inbox",
              summary: "Captured thoughts deferred for later triage",
              status: "waiting",
              tags: [...new Set(["inbox", ...decision.tags, ...thought.tags])],
              orb: inboxOrb,
              events: [
                Thread.makeEvent("thought", thought.raw, {
                  thoughtId: thought.id,
                  data: { deferred: true, reason: decision.reason },
                }),
              ],
            });
            const saved = yield* threadStore.save(inboxThread);
            return { _tag: "Deferred", thought, decision, thread: saved };
          }
        }
      });

    const compileRexConfig = (overrides?: RexConfig.RexConfig): RexConfig.RexConfig => {
      const cliCommand = config.cliCommand ?? config.launcher?.command ?? ["thought-harness"];
      const agents: Agent.AgentSpec[] = [];
      const seenAgents = new Set<string>();
      for (const pb of config.playbooks) {
        if (pb.defaultAgent && !seenAgents.has(pb.defaultAgent.id)) {
          seenAgents.add(pb.defaultAgent.id);
          agents.push(pb.defaultAgent);
        }
      }

      const launcherCfg = RexConfig.thoughtLauncher({
        key: config.launcher?.key ?? "cmd+shift+space",
        actionName: config.launcher?.actionName ?? "thought_capture",
        title: config.launcher?.title ?? `${config.name}: Capture Thought`,
        presentation: config.launcher?.presentation ?? "floating",
        ...(config.launcher?.splitDirection !== undefined
          ? { splitDirection: config.launcher.splitDirection }
          : {}),
        ...(config.launcher?.cwd !== undefined ? { cwd: config.launcher.cwd } : {}),
        command: cliCommand,
        playbooks: config.playbooks.map((p) => ({
          id: p.id,
          title: p.title,
          subtitle: p.description,
          ...(p.icon !== undefined ? { icon: p.icon } : {}),
        })),
      });

      const playbookActions = RexConfig.make({
        actions: config.playbooks.map((pb) => ({
          name: `thought_playbook_${pb.id.replaceAll(/[^a-zA-Z0-9_]/g, "_")}`,
          title: `Thought: ${pb.title}`,
          description: pb.description,
          category: "Thought Playbooks",
          keywords: [pb.id, ...(pb.triggers?.tags ?? []), ...(pb.triggers?.keywords ?? [])].join(
            " ",
          ),
          args: { prompt: "string?" },
          steps: [
            {
              _tag: "NativeThoughtPrompt",
              title: pb.title,
              placeholder: `Thought for ${pb.title}...`,
              confirm: `Run ${pb.title}`,
              cliCommand: [...cliCommand, "--playbook", pb.id],
            },
          ],
        })),
      });

      return RexConfig.merge(
        RexConfig.resumeRulesForAgents(agents),
        launcherCfg,
        playbookActions,
        config.rexConfig ?? RexConfig.empty,
        overrides ?? RexConfig.empty,
      );
    };

    const shape: HarnessShape = {
      config,
      backend: mux.backend,
      playbooks: () => config.playbooks,
      threads: (filter) => threadStore.list(filter),

      preview: (input, options) =>
        Effect.gen(function* () {
          const thought = normalizeThought(input, options);
          const threads = yield* threadStore.list();
          const decision = yield* triager.triage({
            thought,
            threads,
            playbooks: config.playbooks.map(toPlaybookSummary),
            defaultPlaybook: defaultPlaybookId,
            ...(config.defaultOrb !== undefined ? { defaultOrb: config.defaultOrb } : {}),
          });
          return {
            thought,
            decision,
            topThreads: Triage.scoreThreads(thought, threads).slice(0, 5),
          };
        }),

      submit: (input, options) =>
        Effect.gen(function* () {
          const thought = normalizeThought(input, options);
          const threads = yield* threadStore.list();
          const decision = yield* triager.triage({
            thought,
            threads,
            playbooks: config.playbooks.map(toPlaybookSummary),
            defaultPlaybook: defaultPlaybookId,
            ...(config.defaultOrb !== undefined ? { defaultOrb: config.defaultOrb } : {}),
          });
          if (decision._tag === "Clarify") {
            return { _tag: "NeedsClarification", thought, decision };
          }
          return yield* executeDecision(thought, decision);
        }),

      resolve: (thought, decision) => executeDecision(thought, decision),

      focusThread: (threadId) =>
        Effect.gen(function* () {
          const found =
            (yield* threadStore.get(threadId)) ?? (yield* threadStore.findBySlug(threadId));
          if (!found) {
            return yield* Effect.fail(
              new ThreadStoreError({ message: `Thread not found: ${threadId}`, threadId }),
            );
          }
          const workspace = found.mux?.workspaceId ?? found.rex.sessionId;
          const host = found.mux?.host ?? found.rex.host;
          const target =
            found.mux?.paneId ??
            found.rex.blockId ??
            found.mux?.tabId ??
            found.rex.windowId ??
            workspace;
          if (target) {
            yield* mux.focus(target, {
              ...(workspace !== undefined ? { workspace } : {}),
              ...(host !== undefined ? { host } : {}),
            });
          }
          return found;
        }),

      captureThread: (threadId, options) =>
        Effect.gen(function* () {
          const found =
            (yield* threadStore.get(threadId)) ?? (yield* threadStore.findBySlug(threadId));
          if (!found) {
            return yield* Effect.fail(
              new ThreadStoreError({ message: `Thread not found: ${threadId}`, threadId }),
            );
          }
          const paneId = found.mux?.paneId ?? found.rex.blockId;
          if (!paneId) {
            return { thread: found, output: "" };
          }
          const workspace = found.mux?.workspaceId ?? found.rex.sessionId;
          const host = found.mux?.host ?? found.rex.host;
          const output = yield* mux.capture(paneId, {
            ...(workspace !== undefined ? { workspace } : {}),
            ...(host !== undefined ? { host } : {}),
            trim: options?.trim ?? true,
          });
          return { thread: found, output };
        }),

      sendToThread: (threadId, text, options) =>
        Effect.gen(function* () {
          const found =
            (yield* threadStore.get(threadId)) ?? (yield* threadStore.findBySlug(threadId));
          if (!found) {
            return yield* Effect.fail(
              new ThreadStoreError({ message: `Thread not found: ${threadId}`, threadId }),
            );
          }
          const wokeOrb = yield* orbProvider.wake(found.orb);
          const paneId = found.mux?.paneId ?? found.rex.blockId;
          if (paneId) {
            const workspace = found.mux?.workspaceId ?? found.rex.sessionId;
            const host = found.mux?.host ?? found.rex.host;
            if (options?.focus) {
              yield* mux.focus(paneId, {
                ...(workspace !== undefined ? { workspace } : {}),
                ...(host !== undefined ? { host } : {}),
              });
            }
            yield* mux.send(paneId, text, {
              ...(workspace !== undefined ? { workspace } : {}),
              ...(host !== undefined ? { host } : {}),
              enter: options?.enter ?? true,
            });
          }
          return yield* threadStore.save({
            ...found,
            orb: wokeOrb,
            status: "active",
            events: [...found.events, Thread.makeEvent("agent", `Sent input to thread: ${text}`)],
          });
        }),

      setThreadStatus: (threadId, status) =>
        Effect.gen(function* () {
          const found =
            (yield* threadStore.get(threadId)) ?? (yield* threadStore.findBySlug(threadId));
          if (!found) {
            return yield* Effect.fail(
              new ThreadStoreError({ message: `Thread not found: ${threadId}`, threadId }),
            );
          }
          const orb =
            status === "archived" || status === "done" || status === "idle"
              ? yield* orbProvider.sleep(found.orb)
              : yield* orbProvider.wake(found.orb);
          return yield* threadStore.save({
            ...found,
            orb,
            status,
            events: [...found.events, Thread.makeEvent("status", `Status changed to ${status}`)],
          });
        }),

      archiveThread: (threadId) =>
        Effect.gen(function* () {
          const found =
            (yield* threadStore.get(threadId)) ?? (yield* threadStore.findBySlug(threadId));
          if (!found) {
            return yield* Effect.fail(
              new ThreadStoreError({ message: `Thread not found: ${threadId}`, threadId }),
            );
          }
          const sleptOrb = yield* orbProvider.sleep(found.orb);
          return yield* threadStore.save({
            ...found,
            orb: sleptOrb,
            status: "archived",
            events: [
              ...found.events,
              Thread.makeEvent("status", "Archived thread and put orb to sleep"),
            ],
          });
        }),

      compileRexConfig,

      installRexConfig: (options = {}) =>
        Effect.gen(function* () {
          const compiled = compileRexConfig(options.overrides);
          const written = yield* RexConfig.writeFile(compiled, options.path);
          const rexCli = Rex.makeCliRex();
          let checked = false;
          if (options.check ?? true) {
            const res = yield* rexCli.configCheck(written.path);
            checked = res.ok;
          }
          if (options.reload) {
            if (mux.backend === "rex" && mux.reloadConfig) {
              yield* mux.reloadConfig();
            } else {
              yield* rexCli.configReload();
            }
          }
          return { path: written.path, lua: written.lua, checked };
        }),
    };

    return shape;
  });

export const layer = (config: HarnessConfig) => Layer.effect(Harness, make(config));
