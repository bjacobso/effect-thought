import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import { promisify } from "node:util";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { MuxError } from "./Errors.js";
import * as Rex from "./Rex.js";
import * as RexLayout from "./RexLayout.js";

const execFileAsync = promisify(execFile);

export const MuxPane = Schema.Struct({
  id: Schema.NonEmptyString,
  workspaceId: Schema.NonEmptyString,
  tabId: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  cwd: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type MuxPane = typeof MuxPane.Type;

export const MuxTab = Schema.Struct({
  id: Schema.NonEmptyString,
  workspaceId: Schema.NonEmptyString,
  title: Schema.String,
  focusedPaneId: Schema.optionalKey(Schema.String),
  paneIds: Schema.Array(Schema.String),
});
export type MuxTab = typeof MuxTab.Type;

export const MuxWorkspace = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.String,
  host: Schema.optionalKey(Schema.String),
  activeTabId: Schema.optionalKey(Schema.String),
  tabs: Schema.Array(MuxTab),
  panes: Schema.Array(MuxPane),
});
export type MuxWorkspace = typeof MuxWorkspace.Type;

export const MuxWhoami = Schema.Struct({
  backend: Schema.NonEmptyString,
  workspaceId: Schema.optionalKey(Schema.String),
  paneId: Schema.optionalKey(Schema.String),
  server: Schema.optionalKey(Schema.String),
});
export type MuxWhoami = typeof MuxWhoami.Type;

export const MuxEvent = Schema.Struct({
  type: Schema.NonEmptyString,
  workspaceId: Schema.optionalKey(Schema.String),
  tabId: Schema.optionalKey(Schema.String),
  paneId: Schema.optionalKey(Schema.String),
  at: Schema.String,
  payload: Schema.Record(Schema.String, Schema.Unknown),
});
export type MuxEvent = typeof MuxEvent.Type;

export interface MuxCapabilities {
  readonly floatingLayers: boolean;
  readonly remoteHosts: boolean;
  readonly eventStream: boolean;
  readonly configReload: boolean;
  readonly agentReporting: boolean;
}

export interface MuxTargetOptions {
  readonly workspace?: string;
  readonly host?: string;
  readonly client?: string;
}

export interface CreateWorkspaceOptions extends MuxTargetOptions {
  readonly name: string;
  readonly cwd?: string;
  readonly command?: readonly string[];
}

export interface CreateTabOptions extends MuxTargetOptions {
  readonly title: string;
  readonly layout?: RexLayout.LayoutNode;
  readonly cwd?: string;
  readonly command?: readonly string[];
}

export interface SplitPaneOptions extends MuxTargetOptions {
  readonly paneId?: string;
  readonly direction: "right" | "left" | "below" | "above";
  readonly ratio?: number;
  readonly label?: string;
  readonly cwd?: string;
  readonly command?: readonly string[];
}

export interface CreateOverlayOptions extends MuxTargetOptions {
  readonly title?: string;
  readonly layout: RexLayout.LayoutNode;
}

export interface SendTextOptions extends MuxTargetOptions {
  readonly enter?: boolean;
}

export interface CapturePaneOptions extends MuxTargetOptions {
  readonly trim?: boolean;
  readonly lines?: number;
}

/**
 * Pluggable Terminal Multiplexer service abstraction.
 * Ships with adapters for Rex, Herdr, tmux, and an in-memory simulator,
 * and can be implemented for any other terminal multiplexer (WezTerm, Zellij, cmux, etc.).
 */
export interface MultiplexerShape {
  readonly backend: string;
  readonly capabilities: MuxCapabilities;
  readonly whoami: (options?: MuxTargetOptions) => Effect.Effect<MuxWhoami, MuxError>;
  readonly listWorkspaces: (
    options?: MuxTargetOptions,
  ) => Effect.Effect<readonly MuxWorkspace[], MuxError>;
  readonly inspectWorkspace: (
    workspace?: string,
    options?: MuxTargetOptions,
  ) => Effect.Effect<MuxWorkspace | undefined, MuxError>;
  readonly createWorkspace: (
    options: CreateWorkspaceOptions,
  ) => Effect.Effect<MuxWorkspace, MuxError>;
  readonly closeWorkspace: (
    workspace: string,
    options?: MuxTargetOptions,
  ) => Effect.Effect<void, MuxError>;
  readonly createTab: (options: CreateTabOptions) => Effect.Effect<MuxTab, MuxError>;
  readonly splitPane: (options: SplitPaneOptions) => Effect.Effect<MuxPane, MuxError>;
  readonly createOverlay: (options: CreateOverlayOptions) => Effect.Effect<MuxPane, MuxError>;
  readonly focus: (target: string, options?: MuxTargetOptions) => Effect.Effect<void, MuxError>;
  readonly zoom: (
    paneId: string,
    on: boolean,
    options?: MuxTargetOptions,
  ) => Effect.Effect<void, MuxError>;
  readonly send: (
    paneId: string,
    text: string,
    options?: SendTextOptions,
  ) => Effect.Effect<void, MuxError>;
  readonly sendKey: (
    paneId: string,
    key: string,
    options?: MuxTargetOptions,
  ) => Effect.Effect<void, MuxError>;
  readonly capture: (
    paneId: string,
    options?: CapturePaneOptions,
  ) => Effect.Effect<string, MuxError>;
  readonly events: (options?: MuxTargetOptions) => Stream.Stream<MuxEvent, MuxError>;
  readonly reloadConfig?: () => Effect.Effect<void, MuxError>;
}

export class Multiplexer extends Context.Service<Multiplexer, MultiplexerShape>()(
  "effect-thought/Multiplexer",
) {}

export const layer = (mux: MultiplexerShape) => Layer.succeed(Multiplexer, mux);

/** Helper to define and wrap any custom multiplexer implementation as an Effect `Layer`. */
export const custom = (mux: MultiplexerShape) => layer(mux);

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

const asString = (value: unknown): string | undefined =>
  typeof value === "string" && value.length > 0 ? value : undefined;

const parseJsonLoose = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return { raw: trimmed };
  }
};

const shellQuote = (arg: string): string =>
  /^[a-zA-Z0-9_./:@%+=,-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`;

const argvToCommandLine = (argv: readonly string[]): string => argv.map(shellQuote).join(" ");

// ---------------------------------------------------------------------------
// 1. Rex Adapter
// ---------------------------------------------------------------------------

const toMuxErrorFromRex = (err: {
  readonly message: string;
  readonly command?: readonly string[];
  readonly exitCode?: number;
  readonly stderr?: string;
  readonly cause?: unknown;
}): MuxError =>
  new MuxError({
    backend: "rex",
    message: err.message,
    ...(err.command !== undefined ? { command: err.command } : {}),
    ...(err.exitCode !== undefined ? { exitCode: err.exitCode } : {}),
    ...(err.stderr !== undefined ? { stderr: err.stderr } : {}),
    ...(err.cause !== undefined ? { cause: err.cause } : {}),
  });

const rexTarget = (opts?: MuxTargetOptions): Rex.RexTargetOptions => ({
  ...(opts?.workspace !== undefined ? { session: opts.workspace } : {}),
  ...(opts?.host !== undefined ? { host: opts.host } : {}),
  ...(opts?.client !== undefined ? { client: opts.client } : {}),
});

const rexBlockToPane = (b: Rex.RexBlock): MuxPane => ({
  id: b.id,
  workspaceId: b.sessionId,
  ...(b.windowId !== undefined ? { tabId: b.windowId } : {}),
  ...(b.label !== undefined ? { label: b.label } : {}),
  ...(b.cwd !== undefined ? { cwd: b.cwd } : {}),
  ...(b.command !== undefined ? { command: [...b.command] } : {}),
});

const rexWindowToTab = (w: Rex.RexWindow): MuxTab => ({
  id: w.id,
  workspaceId: w.sessionId,
  title: w.title,
  ...(w.focusedBlockId !== undefined ? { focusedPaneId: w.focusedBlockId } : {}),
  paneIds: [...w.blockIds],
});

const rexSessionToWorkspace = (s: Rex.RexSession): MuxWorkspace => ({
  id: s.id,
  name: s.name,
  ...(s.host !== undefined ? { host: s.host } : {}),
  ...(s.activeWindowId !== undefined ? { activeTabId: s.activeWindowId } : {}),
  tabs: s.windows.map(rexWindowToTab),
  panes: s.blocks.map(rexBlockToPane),
});

/**
 * Adapt any `Rex.RexShape` (live CLI or in-memory simulator) to the generic `Multiplexer` interface.
 */
export const fromRex = (rex: Rex.RexShape): MultiplexerShape => ({
  backend: "rex",
  capabilities: {
    floatingLayers: true,
    remoteHosts: true,
    eventStream: true,
    configReload: true,
    agentReporting: false,
  },
  whoami: (opts) =>
    Effect.map(Effect.mapError(rex.whoami(rexTarget(opts)), toMuxErrorFromRex), (w) => ({
      backend: "rex",
      ...(w.sessionId !== undefined ? { workspaceId: w.sessionId } : {}),
      ...(w.blockId !== undefined ? { paneId: w.blockId } : {}),
      ...(w.server !== undefined ? { server: w.server } : {}),
    })),
  listWorkspaces: (opts) =>
    Effect.map(Effect.mapError(rex.listSessions(rexTarget(opts)), toMuxErrorFromRex), (list) =>
      list.map(rexSessionToWorkspace),
    ),
  inspectWorkspace: (workspace, opts) =>
    Effect.map(
      Effect.mapError(rex.inspectSession(workspace, rexTarget(opts)), toMuxErrorFromRex),
      (s) => (s ? rexSessionToWorkspace(s) : undefined),
    ),
  createWorkspace: (opts) =>
    Effect.map(
      Effect.mapError(
        rex.newSession({
          ...rexTarget(opts),
          name: opts.name,
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: opts.command } : {}),
        }),
        toMuxErrorFromRex,
      ),
      rexSessionToWorkspace,
    ),
  closeWorkspace: (workspace, opts) =>
    Effect.mapError(rex.killSession(workspace, rexTarget(opts)), toMuxErrorFromRex),
  createTab: (opts) =>
    Effect.map(
      Effect.mapError(
        rex.newWindow({
          ...rexTarget(opts),
          title: opts.title,
          ...(opts.layout !== undefined ? { layout: opts.layout } : {}),
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: opts.command } : {}),
        }),
        toMuxErrorFromRex,
      ),
      rexWindowToTab,
    ),
  splitPane: (opts) =>
    Effect.map(
      Effect.mapError(
        rex.split({
          ...rexTarget(opts),
          ...(opts.paneId !== undefined ? { blockId: opts.paneId } : {}),
          direction: opts.direction,
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: opts.command } : {}),
        }),
        toMuxErrorFromRex,
      ),
      rexBlockToPane,
    ),
  createOverlay: (opts) =>
    Effect.map(
      Effect.mapError(
        rex.newLayer({
          ...rexTarget(opts),
          ...(opts.title !== undefined ? { title: opts.title } : {}),
          layout: opts.layout,
        }),
        toMuxErrorFromRex,
      ),
      rexBlockToPane,
    ),
  focus: (target, opts) => Effect.mapError(rex.focus(target, rexTarget(opts)), toMuxErrorFromRex),
  zoom: (paneId, on, opts) =>
    Effect.mapError(rex.zoom(paneId, on, rexTarget(opts)), toMuxErrorFromRex),
  send: (paneId, text, opts) =>
    Effect.mapError(
      rex.send(paneId, text, {
        ...rexTarget(opts),
        ...(opts?.enter !== undefined ? { enter: opts.enter } : {}),
      }),
      toMuxErrorFromRex,
    ),
  sendKey: (paneId, key, opts) =>
    Effect.mapError(rex.sendKey(paneId, key, rexTarget(opts)), toMuxErrorFromRex),
  capture: (paneId, opts) =>
    Effect.mapError(
      rex.capture(paneId, {
        ...rexTarget(opts),
        ...(opts?.trim !== undefined ? { trim: opts.trim } : {}),
      }),
      toMuxErrorFromRex,
    ),
  events: (opts) =>
    Stream.map(Stream.mapError(rex.events(rexTarget(opts)), toMuxErrorFromRex), (e) => ({
      type: e.type,
      ...(e.sessionId !== undefined ? { workspaceId: e.sessionId } : {}),
      ...(e.windowId !== undefined ? { tabId: e.windowId } : {}),
      ...(e.blockId !== undefined ? { paneId: e.blockId } : {}),
      at: e.at,
      payload: e.payload,
    })),
  reloadConfig: () => Effect.mapError(rex.configReload(), toMuxErrorFromRex),
});

/** Lift an existing `Rex.Rex` layer directly into `Multiplexer`. */
export const fromRexService = Layer.effect(Multiplexer, Effect.map(Rex.Rex, fromRex));

/** Live Rex `Multiplexer` layer. */
export const rex = (options: Rex.CliRexOptions = {}) =>
  Layer.sync(Multiplexer, () => fromRex(Rex.makeCliRex(options)));

// ---------------------------------------------------------------------------
// 2. Herdr Adapter (https://herdr.dev)
// ---------------------------------------------------------------------------

export interface HerdrMuxOptions {
  readonly binary?: string;
  readonly session?: string;
  readonly remote?: string;
  readonly timeoutMs?: number;
}

const extractIdFromOutput = (raw: string, keys: readonly string[]): string | undefined => {
  const parsed = parseJsonLoose(raw);
  const obj = asRecord(parsed);
  for (const key of keys) {
    const direct = asString(obj[key]);
    if (direct) return direct;
  }
  // Plain text fallback (e.g. `workspace_id: ws_1` or single token line)
  for (const key of keys) {
    const match = new RegExp(`${key}\\s*[:=]\\s*(\\S+)`, "i").exec(raw);
    if (match?.[1]) return match[1].replace(/[",}]+$/, "");
  }
  const firstToken = raw.trim().split(/\s+/)[0];
  return firstToken && firstToken.length > 0 ? firstToken : undefined;
};

/**
 * Live `Multiplexer` adapter for **Herdr** (`herdr workspace`, `herdr tab`, `herdr pane`, `herdr agent`).
 */
export const makeHerdrMux = (options: HerdrMuxOptions = {}): MultiplexerShape => {
  const binary = options.binary ?? "herdr";
  const timeoutMs = options.timeoutMs ?? 15_000;

  const execHerdr = (
    args: readonly string[],
    target?: MuxTargetOptions,
  ): Effect.Effect<string, MuxError> => {
    const prefix: string[] = [];
    const remote = target?.host ?? options.remote;
    if (remote) prefix.push("--remote", remote);
    if (options.session) prefix.push("--session", options.session);
    const fullArgs = [...prefix, ...args];
    return Effect.tryPromise({
      try: async () => {
        const { stdout } = await execFileAsync(binary, fullArgs, {
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
        });
        return stdout;
      },
      catch: (cause) => {
        const err = cause as { code?: number; stderr?: string; message?: string };
        return new MuxError({
          backend: "herdr",
          message: err.message ?? `herdr command failed: ${fullArgs.join(" ")}`,
          command: [binary, ...fullArgs],
          ...(typeof err.code === "number" ? { exitCode: err.code } : {}),
          ...(typeof err.stderr === "string" ? { stderr: err.stderr } : {}),
          cause,
        });
      },
    });
  };

  const applyLeafToPane = (
    paneId: string,
    leaf: RexLayout.BlockNode,
    target?: MuxTargetOptions,
  ): Effect.Effect<void, MuxError> =>
    Effect.gen(function* () {
      if (leaf.label) {
        yield* Effect.catch(
          execHerdr(["pane", "rename", paneId, leaf.label], target),
          () => Effect.void,
        );
      }
      if (leaf.command && leaf.command.length > 0) {
        yield* execHerdr(["pane", "run", paneId, argvToCommandLine(leaf.command)], target);
      } else if (leaf.initialInput) {
        yield* execHerdr(["pane", "send-text", paneId, leaf.initialInput], target);
      }
    });

  const buildLayoutInPane = (
    rootPaneId: string,
    node: RexLayout.LayoutNode,
    target?: MuxTargetOptions,
  ): Effect.Effect<string[], MuxError> =>
    Effect.gen(function* () {
      if (node._tag === "Block") {
        yield* applyLeafToPane(rootPaneId, node, target);
        return [rootPaneId];
      }
      const direction = node._tag === "Horizontal" ? "right" : "down";
      const secondLeaf = RexLayout.blocks(node.second)[0];
      const splitOut = yield* execHerdr(
        [
          "pane",
          "split",
          rootPaneId,
          "--direction",
          direction,
          "--ratio",
          String(Number((1 - node.ratio).toFixed(2))),
          ...(secondLeaf?.cwd ? ["--cwd", secondLeaf.cwd] : []),
          "--no-focus",
        ],
        target,
      );
      const secondPaneId =
        extractIdFromOutput(splitOut, ["pane_id", "id"]) ??
        `herdr_pane_${crypto.randomUUID().slice(0, 8)}`;
      const firstIds = yield* buildLayoutInPane(rootPaneId, node.first, target);
      const secondIds = yield* buildLayoutInPane(secondPaneId, node.second, target);
      return [...firstIds, ...secondIds];
    });

  return {
    backend: "herdr",
    capabilities: {
      floatingLayers: false,
      remoteHosts: true,
      eventStream: false,
      configReload: true,
      agentReporting: true,
    },

    whoami: (target) =>
      Effect.gen(function* () {
        const out = yield* execHerdr(["pane", "current"], target);
        const obj = asRecord(parseJsonLoose(out));
        const workspaceId = asString(obj["workspace_id"]) ?? asString(obj["workspace"]);
        const paneId = extractIdFromOutput(out, ["pane_id", "id"]);
        return {
          backend: "herdr",
          ...(workspaceId !== undefined ? { workspaceId } : {}),
          ...(paneId !== undefined ? { paneId } : {}),
          ...(options.session !== undefined ? { server: options.session } : {}),
        };
      }),

    listWorkspaces: (target) =>
      Effect.map(execHerdr(["api", "snapshot"], target), (out) => {
        const parsed = asRecord(parseJsonLoose(out));
        const rawWorkspaces = Array.isArray(parsed["workspaces"]) ? parsed["workspaces"] : [];
        return rawWorkspaces.map((w): MuxWorkspace => {
          const wo = asRecord(w);
          const id = asString(wo["id"]) ?? asString(wo["workspace_id"]) ?? "ws";
          const name = asString(wo["label"]) ?? asString(wo["name"]) ?? id;
          const rawTabs = Array.isArray(wo["tabs"]) ? wo["tabs"] : [];
          const tabs: MuxTab[] = [];
          const panes: MuxPane[] = [];
          for (const t of rawTabs) {
            const to = asRecord(t);
            const tid = asString(to["id"]) ?? asString(to["tab_id"]) ?? "tab";
            const rawPanes = Array.isArray(to["panes"]) ? to["panes"] : [];
            const paneIds: string[] = [];
            for (const p of rawPanes) {
              const po = asRecord(p);
              const pid = asString(po["id"]) ?? asString(po["pane_id"]) ?? "pane";
              const label = asString(po["label"]);
              const cwd = asString(po["cwd"]);
              paneIds.push(pid);
              panes.push({
                id: pid,
                workspaceId: id,
                tabId: tid,
                ...(label !== undefined ? { label } : {}),
                ...(cwd !== undefined ? { cwd } : {}),
              });
            }
            const focusedPaneId = asString(to["focused_pane_id"]) ?? paneIds[0];
            tabs.push({
              id: tid,
              workspaceId: id,
              title: asString(to["label"]) ?? asString(to["title"]) ?? tid,
              ...(focusedPaneId !== undefined ? { focusedPaneId } : {}),
              paneIds,
            });
          }
          const activeTabId = asString(wo["active_tab_id"]) ?? tabs[0]?.id;
          return {
            id,
            name,
            ...(target?.host !== undefined ? { host: target.host } : {}),
            ...(activeTabId !== undefined ? { activeTabId } : {}),
            tabs,
            panes,
          };
        });
      }),

    inspectWorkspace: (workspace, target) =>
      Effect.catch(
        Effect.map(
          execHerdr(workspace ? ["workspace", "get", workspace] : ["api", "snapshot"], target),
          (out) => {
            const obj = asRecord(parseJsonLoose(out));
            const id = asString(obj["id"]) ?? asString(obj["workspace_id"]) ?? workspace ?? "ws";
            return {
              id,
              name: asString(obj["label"]) ?? asString(obj["name"]) ?? id,
              tabs: [],
              panes: [],
            };
          },
        ),
        () => Effect.succeed(undefined),
      ),

    createWorkspace: (opts) =>
      Effect.gen(function* () {
        const out = yield* execHerdr(
          [
            "workspace",
            "create",
            "--label",
            opts.name,
            ...(opts.cwd ? ["--cwd", opts.cwd] : []),
            "--focus",
          ],
          opts,
        );
        const wsId =
          extractIdFromOutput(out, ["workspace_id", "id"]) ??
          `herdr_ws_${crypto.randomUUID().slice(0, 8)}`;
        const tabId = extractIdFromOutput(out, ["tab_id"]);
        const paneId = extractIdFromOutput(out, ["pane_id"]);
        if (paneId && opts.command && opts.command.length > 0) {
          yield* execHerdr(["pane", "run", paneId, argvToCommandLine(opts.command)], opts);
        }
        const panes: MuxPane[] = paneId
          ? [
              {
                id: paneId,
                workspaceId: wsId,
                ...(tabId !== undefined ? { tabId } : {}),
                ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
                ...(opts.command !== undefined ? { command: [...opts.command] } : {}),
              },
            ]
          : [];
        const tabs: MuxTab[] = tabId
          ? [
              {
                id: tabId,
                workspaceId: wsId,
                title: opts.name,
                ...(paneId !== undefined ? { focusedPaneId: paneId } : {}),
                paneIds: paneId ? [paneId] : [],
              },
            ]
          : [];
        return {
          id: wsId,
          name: opts.name,
          ...(opts.host !== undefined ? { host: opts.host } : {}),
          ...(tabId !== undefined ? { activeTabId: tabId } : {}),
          tabs,
          panes,
        };
      }),

    closeWorkspace: (workspace, target) =>
      Effect.asVoid(execHerdr(["workspace", "close", workspace], target)),

    createTab: (opts) =>
      Effect.gen(function* () {
        const firstLeaf = opts.layout ? RexLayout.blocks(opts.layout)[0] : undefined;
        const cwd = firstLeaf?.cwd ?? opts.cwd;
        const out = yield* execHerdr(
          [
            "tab",
            "create",
            ...(opts.workspace ? ["--workspace", opts.workspace] : []),
            "--label",
            opts.title,
            ...(cwd ? ["--cwd", cwd] : []),
            "--focus",
          ],
          opts,
        );
        const tabId =
          extractIdFromOutput(out, ["tab_id", "id"]) ??
          `herdr_tab_${crypto.randomUUID().slice(0, 8)}`;
        const workspaceId =
          opts.workspace ?? extractIdFromOutput(out, ["workspace_id"]) ?? "default";
        const rootPaneId = extractIdFromOutput(out, ["pane_id"]);

        let paneIds: string[] = rootPaneId ? [rootPaneId] : [];
        if (rootPaneId && opts.layout) {
          paneIds = yield* buildLayoutInPane(rootPaneId, opts.layout, opts);
        } else if (rootPaneId && opts.command && opts.command.length > 0) {
          yield* execHerdr(["pane", "run", rootPaneId, argvToCommandLine(opts.command)], opts);
        }

        return {
          id: tabId,
          workspaceId,
          title: opts.title,
          ...(paneIds[0] !== undefined ? { focusedPaneId: paneIds[0] } : {}),
          paneIds,
        };
      }),

    splitPane: (opts) =>
      Effect.gen(function* () {
        const herdrDir =
          opts.direction === "below" || opts.direction === "above" ? "down" : "right";
        const out = yield* execHerdr(
          [
            "pane",
            "split",
            ...(opts.paneId ? [opts.paneId] : ["--current"]),
            "--direction",
            herdrDir,
            ...(opts.ratio !== undefined ? ["--ratio", String(opts.ratio)] : []),
            ...(opts.cwd ? ["--cwd", opts.cwd] : []),
            "--focus",
          ],
          opts,
        );
        const paneId =
          extractIdFromOutput(out, ["pane_id", "id"]) ??
          `herdr_pane_${crypto.randomUUID().slice(0, 8)}`;
        if (opts.label) {
          yield* Effect.catch(
            execHerdr(["pane", "rename", paneId, opts.label], opts),
            () => Effect.void,
          );
        }
        if (opts.command && opts.command.length > 0) {
          yield* execHerdr(["pane", "run", paneId, argvToCommandLine(opts.command)], opts);
        }
        return {
          id: paneId,
          workspaceId: opts.workspace ?? "default",
          ...(opts.label !== undefined ? { label: opts.label } : {}),
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: [...opts.command] } : {}),
        };
      }),

    // Herdr does not have floating layers yet -> cleanly opens a focused tab!
    createOverlay: (opts) =>
      Effect.gen(function* () {
        const tab = yield* makeHerdrMux(options).createTab({
          ...opts,
          title: opts.title ?? "Thought Overlay",
          layout: opts.layout,
        });
        return {
          id: tab.focusedPaneId ?? tab.paneIds[0] ?? tab.id,
          workspaceId: tab.workspaceId,
          tabId: tab.id,
          ...(opts.title !== undefined ? { label: opts.title } : {}),
        };
      }),

    focus: (target, opts) =>
      Effect.catch(Effect.asVoid(execHerdr(["agent", "focus", target], opts)), () =>
        Effect.catch(Effect.asVoid(execHerdr(["tab", "focus", target], opts)), () =>
          Effect.asVoid(execHerdr(["workspace", "focus", target], opts)),
        ),
      ),

    zoom: (paneId, on, opts) =>
      Effect.asVoid(execHerdr(["pane", "zoom", paneId, on ? "--on" : "--off"], opts)),

    send: (paneId, text, opts) =>
      opts?.enter
        ? Effect.asVoid(execHerdr(["pane", "run", paneId, text], opts))
        : Effect.asVoid(execHerdr(["pane", "send-text", paneId, text], opts)),

    sendKey: (paneId, key, opts) =>
      Effect.asVoid(execHerdr(["pane", "send-keys", paneId, key], opts)),

    capture: (paneId, opts) =>
      Effect.map(
        execHerdr(
          [
            "pane",
            "read",
            paneId,
            "--source",
            "recent",
            "--format",
            "text",
            ...(opts?.lines !== undefined ? ["--lines", String(opts.lines)] : []),
          ],
          opts,
        ),
        (out) => (opts?.trim ? out.trim() : out),
      ),

    events: () => Stream.empty,

    reloadConfig: () => Effect.asVoid(execHerdr(["server", "reload-config"])),
  };
};

/** Live Herdr `Multiplexer` layer. */
export const herdr = (options: HerdrMuxOptions = {}) =>
  Layer.sync(Multiplexer, () => makeHerdrMux(options));

// ---------------------------------------------------------------------------
// 3. tmux Adapter
// ---------------------------------------------------------------------------

export interface TmuxMuxOptions {
  readonly binary?: string;
  readonly socketName?: string;
  readonly timeoutMs?: number;
}

/**
 * Live `Multiplexer` adapter for **tmux**.
 */
export const makeTmuxMux = (options: TmuxMuxOptions = {}): MultiplexerShape => {
  const binary = options.binary ?? "tmux";
  const timeoutMs = options.timeoutMs ?? 15_000;

  const execTmux = (args: readonly string[]): Effect.Effect<string, MuxError> => {
    const fullArgs = [...(options.socketName ? ["-L", options.socketName] : []), ...args];
    return Effect.tryPromise({
      try: async () => {
        const { stdout } = await execFileAsync(binary, fullArgs, {
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
        });
        return stdout;
      },
      catch: (cause) => {
        const err = cause as { code?: number; stderr?: string; message?: string };
        return new MuxError({
          backend: "tmux",
          message: err.message ?? `tmux command failed: ${fullArgs.join(" ")}`,
          command: [binary, ...fullArgs],
          ...(typeof err.code === "number" ? { exitCode: err.code } : {}),
          ...(typeof err.stderr === "string" ? { stderr: err.stderr } : {}),
          cause,
        });
      },
    });
  };

  return {
    backend: "tmux",
    capabilities: {
      floatingLayers: false,
      remoteHosts: false,
      eventStream: false,
      configReload: false,
      agentReporting: false,
    },

    whoami: () =>
      Effect.map(execTmux(["display-message", "-p", "#{session_id}\t#{pane_id}"]), (out) => {
        const [workspaceId, paneId] = out.trim().split("\t");
        return {
          backend: "tmux",
          ...(workspaceId ? { workspaceId } : {}),
          ...(paneId ? { paneId } : {}),
        };
      }),

    listWorkspaces: () =>
      Effect.map(execTmux(["list-sessions", "-F", "#{session_id}\t#{session_name}"]), (out) =>
        out
          .trim()
          .split("\n")
          .filter((line) => line.length > 0)
          .map((line) => {
            const [id, name] = line.split("\t");
            return {
              id: id ?? "0",
              name: name ?? id ?? "0",
              tabs: [],
              panes: [],
            };
          }),
      ),

    inspectWorkspace: (workspace) =>
      Effect.catch(
        Effect.map(
          execTmux([
            "display-message",
            ...(workspace ? ["-t", workspace] : []),
            "-p",
            "#{session_id}\t#{session_name}",
          ]),
          (out) => {
            const [id, name] = out.trim().split("\t");
            return { id: id ?? "0", name: name ?? id ?? "0", tabs: [], panes: [] };
          },
        ),
        () => Effect.succeed(undefined),
      ),

    createWorkspace: (opts) =>
      Effect.map(
        execTmux([
          "new-session",
          "-d",
          "-P",
          "-F",
          "#{session_id}\t#{window_id}\t#{pane_id}",
          "-s",
          opts.name,
          ...(opts.cwd ? ["-c", opts.cwd] : []),
          ...(opts.command && opts.command.length > 0 ? [argvToCommandLine(opts.command)] : []),
        ]),
        (out) => {
          const [wsId, winId, paneId] = out.trim().split("\t");
          const id = wsId || opts.name;
          return {
            id,
            name: opts.name,
            ...(winId ? { activeTabId: winId } : {}),
            tabs: winId
              ? [
                  {
                    id: winId,
                    workspaceId: id,
                    title: opts.name,
                    ...(paneId ? { focusedPaneId: paneId } : {}),
                    paneIds: paneId ? [paneId] : [],
                  },
                ]
              : [],
            panes: paneId
              ? [{ id: paneId, workspaceId: id, ...(winId ? { tabId: winId } : {}) }]
              : [],
          };
        },
      ),

    closeWorkspace: (workspace) => Effect.asVoid(execTmux(["kill-session", "-t", workspace])),

    createTab: (opts) =>
      Effect.gen(function* () {
        const leaves = opts.layout ? RexLayout.blocks(opts.layout) : [];
        const first = leaves[0];
        const out = yield* execTmux([
          "new-window",
          "-P",
          "-F",
          "#{session_id}\t#{window_id}\t#{pane_id}",
          ...(opts.workspace ? ["-t", opts.workspace] : []),
          "-n",
          opts.title,
          ...((first?.cwd ?? opts.cwd) ? ["-c", (first?.cwd ?? opts.cwd)!] : []),
          ...(first?.command && first.command.length > 0
            ? [argvToCommandLine(first.command)]
            : opts.command && opts.command.length > 0
              ? [argvToCommandLine(opts.command)]
              : []),
        ]);
        const [wsId, tabId, firstPane] = out.trim().split("\t");
        const paneIds: string[] = firstPane ? [firstPane] : [];
        for (let i = 1; i < leaves.length; i++) {
          const leaf = leaves[i]!;
          const splitOut = yield* execTmux([
            "split-window",
            "-P",
            "-F",
            "#{pane_id}",
            i === 1 ? "-h" : "-v",
            ...(firstPane ? ["-t", firstPane] : []),
            ...(leaf.cwd ? ["-c", leaf.cwd] : []),
            ...(leaf.command && leaf.command.length > 0 ? [argvToCommandLine(leaf.command)] : []),
          ]);
          const pid = splitOut.trim();
          if (pid) paneIds.push(pid);
        }
        return {
          id: tabId || opts.title,
          workspaceId: wsId || opts.workspace || "default",
          title: opts.title,
          ...(paneIds[0] !== undefined ? { focusedPaneId: paneIds[0] } : {}),
          paneIds,
        };
      }),

    splitPane: (opts) =>
      Effect.map(
        execTmux([
          "split-window",
          "-P",
          "-F",
          "#{session_id}\t#{window_id}\t#{pane_id}",
          opts.direction === "below" || opts.direction === "above" ? "-v" : "-h",
          ...(opts.paneId ? ["-t", opts.paneId] : []),
          ...(opts.cwd ? ["-c", opts.cwd] : []),
          ...(opts.command && opts.command.length > 0 ? [argvToCommandLine(opts.command)] : []),
        ]),
        (out) => {
          const [wsId, tabId, paneId] = out.trim().split("\t");
          return {
            id: paneId || `tmux_${crypto.randomUUID().slice(0, 6)}`,
            workspaceId: wsId || opts.workspace || "default",
            ...(tabId ? { tabId } : {}),
            ...(opts.label !== undefined ? { label: opts.label } : {}),
          };
        },
      ),

    createOverlay: (opts) =>
      Effect.map(
        makeTmuxMux(options).createTab({
          ...opts,
          title: opts.title ?? "thought",
          layout: opts.layout,
        }),
        (tab) => ({
          id: tab.focusedPaneId ?? tab.paneIds[0] ?? tab.id,
          workspaceId: tab.workspaceId,
          tabId: tab.id,
          ...(opts.title !== undefined ? { label: opts.title } : {}),
        }),
      ),

    focus: (target) => Effect.asVoid(execTmux(["select-pane", "-t", target])),

    zoom: (paneId) => Effect.asVoid(execTmux(["resize-pane", "-Z", "-t", paneId])),

    send: (paneId, text, opts) =>
      Effect.gen(function* () {
        yield* execTmux(["send-keys", "-t", paneId, "-l", text]);
        if (opts?.enter) {
          yield* execTmux(["send-keys", "-t", paneId, "Enter"]);
        }
      }),

    sendKey: (paneId, key) => Effect.asVoid(execTmux(["send-keys", "-t", paneId, key])),

    capture: (paneId, opts) =>
      Effect.map(
        execTmux([
          "capture-pane",
          "-p",
          "-t",
          paneId,
          ...(opts?.lines !== undefined ? ["-S", `-${opts.lines}`] : []),
        ]),
        (out) => (opts?.trim ? out.trim() : out),
      ),

    events: () => Stream.empty,
  };
};

/** Live tmux `Multiplexer` layer. */
export const tmux = (options: TmuxMuxOptions = {}) =>
  Layer.sync(Multiplexer, () => makeTmuxMux(options));

// ---------------------------------------------------------------------------
// 4. In-Memory Multiplexer Simulator
// ---------------------------------------------------------------------------

export interface MemoryMuxHandle {
  readonly service: MultiplexerShape;
  readonly rex: Rex.MemoryRexHandle;
}

export const makeMemoryMux = (backend = "memory"): MemoryMuxHandle => {
  const rexHandle = Rex.makeMemoryRex();
  const base = fromRex(rexHandle.service);
  return {
    service: { ...base, backend },
    rex: rexHandle,
  };
};

export const memory = (backend = "memory") =>
  Layer.sync(Multiplexer, () => makeMemoryMux(backend).service);
