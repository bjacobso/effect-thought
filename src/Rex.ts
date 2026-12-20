import { execFile, spawn } from "node:child_process";
import * as crypto from "node:crypto";
import { promisify } from "node:util";
import { Cause, Context, Effect, Layer, Queue, Schema, Stream } from "effect";
import { RexError } from "./Errors.js";
import * as RexLayout from "./RexLayout.js";

const execFileAsync = promisify(execFile);

export const RexBlock = Schema.Struct({
  id: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  windowId: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  flavor: Schema.String,
  cwd: Schema.optionalKey(Schema.String),
  command: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type RexBlock = typeof RexBlock.Type;

export const RexWindow = Schema.Struct({
  id: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  title: Schema.String,
  focusedBlockId: Schema.optionalKey(Schema.String),
  blockIds: Schema.Array(Schema.String),
});
export type RexWindow = typeof RexWindow.Type;

export const RexSession = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.String,
  host: Schema.optionalKey(Schema.String),
  activeWindowId: Schema.optionalKey(Schema.String),
  windows: Schema.Array(RexWindow),
  blocks: Schema.Array(RexBlock),
});
export type RexSession = typeof RexSession.Type;

export const RexWhoami = Schema.Struct({
  sessionId: Schema.optionalKey(Schema.String),
  blockId: Schema.optionalKey(Schema.String),
  server: Schema.optionalKey(Schema.String),
});
export type RexWhoami = typeof RexWhoami.Type;

export const RexEvent = Schema.Struct({
  type: Schema.NonEmptyString,
  sessionId: Schema.optionalKey(Schema.String),
  windowId: Schema.optionalKey(Schema.String),
  blockId: Schema.optionalKey(Schema.String),
  at: Schema.String,
  payload: Schema.Record(Schema.String, Schema.Unknown),
});
export type RexEvent = typeof RexEvent.Type;

export interface RexTargetOptions {
  readonly session?: string;
  readonly host?: string;
  readonly client?: string;
}

export interface NewSessionOptions extends RexTargetOptions {
  readonly name: string;
  readonly cwd?: string;
  readonly command?: readonly string[];
}

export interface NewWindowOptions extends RexTargetOptions {
  readonly title: string;
  readonly layout?: RexLayout.LayoutNode;
  readonly cwd?: string;
  readonly command?: readonly string[];
}

export interface SplitOptions extends RexTargetOptions {
  readonly blockId?: string;
  readonly direction: "right" | "left" | "below" | "above";
  readonly cwd?: string;
  readonly command?: readonly string[];
}

export interface NewLayerOptions extends RexTargetOptions {
  readonly title?: string;
  readonly layout: RexLayout.LayoutNode;
}

export interface SendOptions extends RexTargetOptions {
  readonly enter?: boolean;
}

export interface CaptureOptions extends RexTargetOptions {
  readonly trim?: boolean;
}

export interface ConfigCheckResult {
  readonly ok: boolean;
  readonly output: string;
}

export interface RexShape {
  readonly whoami: (options?: RexTargetOptions) => Effect.Effect<RexWhoami, RexError>;
  readonly listSessions: (
    options?: RexTargetOptions,
  ) => Effect.Effect<readonly RexSession[], RexError>;
  readonly inspectSession: (
    session?: string,
    options?: RexTargetOptions,
  ) => Effect.Effect<RexSession | undefined, RexError>;
  readonly newSession: (options: NewSessionOptions) => Effect.Effect<RexSession, RexError>;
  readonly killSession: (
    session: string,
    options?: RexTargetOptions,
  ) => Effect.Effect<void, RexError>;
  readonly newWindow: (options: NewWindowOptions) => Effect.Effect<RexWindow, RexError>;
  readonly split: (options: SplitOptions) => Effect.Effect<RexBlock, RexError>;
  readonly newLayer: (options: NewLayerOptions) => Effect.Effect<RexBlock, RexError>;
  readonly focus: (target: string, options?: RexTargetOptions) => Effect.Effect<void, RexError>;
  readonly zoom: (
    blockId: string,
    on: boolean,
    options?: RexTargetOptions,
  ) => Effect.Effect<void, RexError>;
  readonly send: (
    blockId: string,
    text: string,
    options?: SendOptions,
  ) => Effect.Effect<void, RexError>;
  readonly sendKey: (
    blockId: string,
    key: string,
    options?: RexTargetOptions,
  ) => Effect.Effect<void, RexError>;
  readonly capture: (blockId: string, options?: CaptureOptions) => Effect.Effect<string, RexError>;
  readonly doLua: (script: string, options?: RexTargetOptions) => Effect.Effect<string, RexError>;
  readonly apiCall: (
    method: string,
    args?: Record<string, unknown>,
    options?: RexTargetOptions,
  ) => Effect.Effect<unknown, RexError>;
  readonly configCheck: (filePath?: string) => Effect.Effect<ConfigCheckResult, RexError>;
  readonly configReload: () => Effect.Effect<void, RexError>;
  readonly events: (options?: RexTargetOptions) => Stream.Stream<RexEvent, RexError>;
}

export class Rex extends Context.Service<Rex, RexShape>()("effect-thought/Rex") {}

export const layer = (service: RexShape) => Layer.succeed(Rex, service);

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

export interface CliRexOptions {
  readonly binary?: string;
  readonly defaultHost?: string;
  readonly defaultClient?: string;
  readonly timeoutMs?: number;
}

/**
 * Live `Rex` service backed by the installed `rex` CLI binary.
 */
export const makeCliRex = (options: CliRexOptions = {}): RexShape => {
  const binary = options.binary ?? "rex";
  const timeoutMs = options.timeoutMs ?? 15_000;

  const prefixArgs = (target?: RexTargetOptions): string[] => {
    const out: string[] = [];
    const host = target?.host ?? options.defaultHost;
    const client = target?.client ?? options.defaultClient;
    if (host) out.push("-S", host);
    if (client) out.push("-C", client);
    return out;
  };

  const execRex = (
    args: readonly string[],
    target?: RexTargetOptions,
    stdin?: string,
  ): Effect.Effect<string, RexError> => {
    const fullArgs = [...prefixArgs(target), ...args];
    return Effect.tryPromise({
      try: async () => {
        if (stdin !== undefined) {
          return await new Promise<string>((resolve, reject) => {
            const child = spawn(binary, fullArgs, { stdio: ["pipe", "pipe", "pipe"] });
            let stdout = "";
            let stderr = "";
            child.stdout.on("data", (chunk: Buffer) => {
              stdout += chunk.toString("utf8");
            });
            child.stderr.on("data", (chunk: Buffer) => {
              stderr += chunk.toString("utf8");
            });
            child.on("error", reject);
            child.on("close", (code) => {
              if (code === 0) resolve(stdout);
              else
                reject(Object.assign(new Error(stderr || `rex exited ${code}`), { code, stderr }));
            });
            child.stdin.end(stdin, "utf8");
          });
        }
        const { stdout } = await execFileAsync(binary, fullArgs, {
          timeout: timeoutMs,
          maxBuffer: 16 * 1024 * 1024,
        });
        return stdout;
      },
      catch: (cause) => {
        const err = cause as { code?: number; stderr?: string; message?: string };
        return new RexError({
          message: err.message ?? `rex command failed: ${fullArgs.join(" ")}`,
          command: [binary, ...fullArgs],
          ...(typeof err.code === "number" ? { exitCode: err.code } : {}),
          ...(typeof err.stderr === "string" ? { stderr: err.stderr } : {}),
          cause,
        });
      },
    });
  };

  const toSession = (raw: unknown, host?: string): RexSession => {
    const obj = asRecord(raw);
    const id = asString(obj["session_id"]) ?? asString(obj["id"]) ?? "unknown";
    const name = asString(obj["label"]) ?? asString(obj["name"]) ?? id;
    const rawWindows = Array.isArray(obj["windows"]) ? obj["windows"] : [];
    const windows: RexWindow[] = rawWindows.map((w) => {
      const wo = asRecord(w);
      const wid = asString(wo["window_id"]) ?? asString(wo["id"]) ?? "win";
      const focusedBlockId = asString(wo["focused_block_id"]);
      return {
        id: wid,
        sessionId: id,
        title: asString(wo["title"]) ?? asString(wo["name"]) ?? wid,
        ...(focusedBlockId !== undefined ? { focusedBlockId } : {}),
        blockIds: Array.isArray(wo["block_ids"])
          ? wo["block_ids"].filter((x): x is string => typeof x === "string")
          : focusedBlockId
            ? [focusedBlockId]
            : [],
      };
    });
    const rawBlocks = Array.isArray(obj["blocks"]) ? obj["blocks"] : [];
    const blocks: RexBlock[] = rawBlocks.map((b) => {
      const bo = asRecord(b);
      const bid = asString(bo["block_id"]) ?? asString(bo["id"]) ?? "blk";
      const wid = asString(bo["window_id"]);
      const label = asString(bo["label"]);
      return {
        id: bid,
        sessionId: id,
        ...(wid !== undefined ? { windowId: wid } : {}),
        ...(label !== undefined ? { label } : {}),
        flavor: asString(bo["flavor"]) ?? RexLayout.TERMINAL_FLAVOR,
      };
    });
    const activeWindowId = asString(obj["active_window_id"]);
    return {
      id,
      name,
      ...(host !== undefined ? { host } : {}),
      ...(activeWindowId !== undefined ? { activeWindowId } : {}),
      windows,
      blocks,
    };
  };

  return {
    whoami: (target) =>
      Effect.map(execRex(["whoami", "--json"], target), (out) => {
        const obj = asRecord(parseJsonLoose(out));
        const sessionId = asString(obj["session_id"]);
        const blockId = asString(obj["block_id"]);
        const server = asString(obj["server"]);
        return {
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(blockId !== undefined ? { blockId } : {}),
          ...(server !== undefined ? { server } : {}),
        };
      }),

    listSessions: (target) =>
      Effect.map(execRex(["ls", "--json"], target), (out) => {
        const parsed = parseJsonLoose(out);
        const list = Array.isArray(parsed)
          ? parsed
          : Array.isArray(asRecord(parsed)["sessions"])
            ? (asRecord(parsed)["sessions"] as unknown[])
            : [];
        return list.map((item) => toSession(item, target?.host));
      }),

    inspectSession: (session, target) =>
      Effect.catch(
        Effect.map(
          execRex(["session", "inspect", ...(session ? [session] : []), "--json"], target),
          (out) => toSession(parseJsonLoose(out), target?.host),
        ),
        () => Effect.succeed(undefined),
      ),

    newSession: (opts) =>
      Effect.map(
        execRex(
          [
            "new",
            opts.name,
            "--json",
            ...(opts.cwd ? ["--cwd", opts.cwd] : []),
            ...(opts.command && opts.command.length > 0 ? ["--", ...opts.command] : []),
          ],
          opts,
        ),
        (out) => toSession(parseJsonLoose(out), opts.host),
      ),

    killSession: (session, target) => Effect.asVoid(execRex(["kill", session], target)),

    newWindow: (opts) =>
      Effect.gen(function* () {
        if (opts.layout) {
          const result = yield* execRex(
            [
              "api",
              "call",
              ...(opts.session ? ["-s", opts.session] : []),
              "session.new_window",
              "-",
            ],
            opts,
            JSON.stringify({ title: opts.title, layout: RexLayout.toApiJson(opts.layout) }),
          );
          const obj = asRecord(parseJsonLoose(result));
          const id =
            asString(obj["window_id"]) ??
            asString(obj["id"]) ??
            `win_${crypto.randomUUID().slice(0, 8)}`;
          const focusedBlockId = asString(obj["focused_block_id"]) ?? asString(obj["block_id"]);
          return {
            id,
            sessionId: opts.session ?? asString(obj["session_id"]) ?? "default",
            title: opts.title,
            ...(focusedBlockId !== undefined ? { focusedBlockId } : {}),
            blockIds: focusedBlockId ? [focusedBlockId] : [],
          };
        }

        const out = yield* execRex(
          [
            "window",
            "new",
            opts.title,
            ...(opts.session ? ["-s", opts.session] : []),
            "--json",
            ...(opts.command && opts.command.length > 0 ? ["--", ...opts.command] : []),
          ],
          opts,
        );
        const obj = asRecord(parseJsonLoose(out));
        const id =
          asString(obj["window_id"]) ??
          asString(obj["id"]) ??
          `win_${crypto.randomUUID().slice(0, 8)}`;
        const focusedBlockId = asString(obj["block_id"]) ?? asString(obj["focused_block_id"]);
        return {
          id,
          sessionId: opts.session ?? asString(obj["session_id"]) ?? "default",
          title: opts.title,
          ...(focusedBlockId !== undefined ? { focusedBlockId } : {}),
          blockIds: focusedBlockId ? [focusedBlockId] : [],
        };
      }),

    split: (opts) =>
      Effect.map(
        execRex(
          [
            "split",
            ...(opts.session ? ["-s", opts.session] : []),
            ...(opts.blockId ? ["-b", opts.blockId] : []),
            `--split=${opts.direction}`,
            "--json",
            ...(opts.command && opts.command.length > 0 ? ["--", ...opts.command] : []),
          ],
          opts,
        ),
        (out) => {
          const obj = asRecord(parseJsonLoose(out));
          const id =
            asString(obj["block_id"]) ??
            asString(obj["id"]) ??
            `blk_${crypto.randomUUID().slice(0, 8)}`;
          const windowId = asString(obj["window_id"]);
          return {
            id,
            sessionId: opts.session ?? asString(obj["session_id"]) ?? "default",
            ...(windowId !== undefined ? { windowId } : {}),
            flavor: RexLayout.TERMINAL_FLAVOR,
            ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
            ...(opts.command !== undefined ? { command: [...opts.command] } : {}),
          };
        },
      ),

    newLayer: (opts) =>
      Effect.map(
        execRex(
          ["api", "call", ...(opts.session ? ["-s", opts.session] : []), "session.new_layer", "-"],
          opts,
          JSON.stringify({
            ...(opts.title !== undefined ? { title: opts.title } : {}),
            layout: RexLayout.toApiJson(opts.layout),
          }),
        ),
        (out) => {
          const obj = asRecord(parseJsonLoose(out));
          const id =
            asString(obj["block_id"]) ??
            asString(obj["layer_id"]) ??
            `blk_${crypto.randomUUID().slice(0, 8)}`;
          const windowId = asString(obj["window_id"]);
          return {
            id,
            sessionId: opts.session ?? asString(obj["session_id"]) ?? "default",
            ...(windowId !== undefined ? { windowId } : {}),
            ...(opts.title !== undefined ? { label: opts.title } : {}),
            flavor: RexLayout.TERMINAL_FLAVOR,
          };
        },
      ),

    focus: (target, opts) =>
      Effect.asVoid(
        execRex(["focus", ...(opts?.session ? ["-s", opts.session] : []), target], opts),
      ),

    zoom: (blockId, on, opts) =>
      Effect.asVoid(
        execRex(
          ["zoom", ...(opts?.session ? ["-s", opts.session] : []), blockId, on ? "--on" : "--off"],
          opts,
        ),
      ),

    send: (blockId, text, opts) =>
      Effect.gen(function* () {
        yield* execRex(
          ["send", ...(opts?.session ? ["-s", opts.session] : []), "-b", blockId, text],
          opts,
        );
        if (opts?.enter) {
          yield* execRex(
            ["send-key", ...(opts?.session ? ["-s", opts.session] : []), "-b", blockId, "enter"],
            opts,
          );
        }
      }),

    sendKey: (blockId, key, opts) =>
      Effect.asVoid(
        execRex(
          ["send-key", ...(opts?.session ? ["-s", opts.session] : []), "-b", blockId, key],
          opts,
        ),
      ),

    capture: (blockId, opts) =>
      execRex(
        [
          "capture",
          ...(opts?.session ? ["-s", opts.session] : []),
          "-b",
          blockId,
          ...(opts?.trim ? ["--trim"] : []),
        ],
        opts,
      ),

    doLua: (script, opts) =>
      execRex(["do", ...(opts?.session ? ["-s", opts.session] : []), "-"], opts, script),

    apiCall: (method, args, opts) =>
      Effect.map(
        execRex(
          ["api", "call", ...(opts?.session ? ["-s", opts.session] : []), method, "-"],
          opts,
          JSON.stringify(args ?? {}),
        ),
        parseJsonLoose,
      ),

    configCheck: (filePath) =>
      Effect.catch(
        Effect.map(execRex(["config", "check", ...(filePath ? [filePath] : [])]), (output) => ({
          ok: true,
          output,
        })),
        (err) => Effect.succeed({ ok: false, output: err.stderr ?? err.message }),
      ),

    configReload: () => Effect.asVoid(execRex(["config", "reload"])),

    events: (opts) =>
      Stream.callback<RexEvent, RexError>((queue) => {
        const args = [
          ...prefixArgs(opts),
          "events",
          ...(opts?.session ? ["-s", opts.session] : []),
          "--json",
        ];
        const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
        let buffer = "";
        child.stdout.on("data", (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            const parsed = asRecord(parseJsonLoose(trimmed));
            const sid = asString(parsed["session_id"]);
            const wid = asString(parsed["window_id"]);
            const bid = asString(parsed["block_id"]);
            Queue.offerUnsafe(queue, {
              type: asString(parsed["type"]) ?? asString(parsed["event"]) ?? "unknown",
              ...(sid !== undefined ? { sessionId: sid } : {}),
              ...(wid !== undefined ? { windowId: wid } : {}),
              ...(bid !== undefined ? { blockId: bid } : {}),
              at: new Date().toISOString(),
              payload: parsed,
            });
          }
        });
        child.on("error", (cause) => {
          Queue.failCauseUnsafe(
            queue,
            Cause.fail(
              new RexError({
                message: `rex events failed: ${String(cause)}`,
                command: [binary, ...args],
                cause,
              }),
            ),
          );
        });
        child.on("close", () => {
          Queue.endUnsafe(queue);
        });
        return Effect.sync(() => {
          child.kill();
        });
      }),
  };
};

export const cli = (options: CliRexOptions = {}) => Layer.sync(Rex, () => makeCliRex(options));

export interface MemoryRexState {
  readonly sessions: Map<string, RexSession>;
  readonly buffers: Map<string, string[]>;
  readonly eventsLog: RexEvent[];
  readonly focusedTarget: string | undefined;
  readonly zoomedBlocks: Set<string>;
  readonly luaCalls: string[];
  readonly reloadCount: number;
}

export interface MemoryRexHandle {
  readonly service: RexShape;
  readonly state: () => MemoryRexState;
}

/**
 * Full stateful in-memory Rex multiplexer simulator for tests, previews, and dry-run harnesses.
 */
export const makeMemoryRex = (): MemoryRexHandle => {
  const sessions = new Map<string, RexSession>();
  const buffers = new Map<string, string[]>();
  const eventsLog: RexEvent[] = [];
  const zoomedBlocks = new Set<string>();
  const luaCalls: string[] = [];
  let focusedTarget: string | undefined;
  let reloadCount = 0;
  let seq = 1;

  const next = (prefix: string) => `${prefix}_${seq++}`;

  const recordEvent = (
    type: string,
    extra: {
      readonly sessionId?: string;
      readonly windowId?: string;
      readonly blockId?: string;
      readonly payload?: Record<string, unknown>;
    } = {},
  ) => {
    eventsLog.push({
      type,
      ...(extra.sessionId !== undefined ? { sessionId: extra.sessionId } : {}),
      ...(extra.windowId !== undefined ? { windowId: extra.windowId } : {}),
      ...(extra.blockId !== undefined ? { blockId: extra.blockId } : {}),
      at: new Date().toISOString(),
      payload: extra.payload ?? {},
    });
  };

  const resolveSession = (sessionRef?: string): RexSession | undefined => {
    if (!sessionRef) {
      return [...sessions.values()][0];
    }
    const byId = sessions.get(sessionRef);
    if (byId) return byId;
    for (const s of sessions.values()) {
      if (s.name === sessionRef) return s;
    }
    return undefined;
  };

  const ensureSession = (sessionRef?: string, host?: string): RexSession => {
    const existing = resolveSession(sessionRef);
    if (existing) return existing;
    const id = next("sess");
    const created: RexSession = {
      id,
      name: sessionRef ?? "main",
      ...(host !== undefined ? { host } : {}),
      windows: [],
      blocks: [],
    };
    sessions.set(id, created);
    return created;
  };

  const createBlocksFromLayout = (
    session: RexSession,
    windowId: string,
    layout?: RexLayout.LayoutNode,
    fallback?: { readonly cwd?: string; readonly command?: readonly string[] },
  ): RexBlock[] => {
    const leaves = layout
      ? RexLayout.blocks(layout)
      : [
          RexLayout.terminal({
            ...(fallback?.cwd !== undefined ? { cwd: fallback.cwd } : {}),
            ...(fallback?.command !== undefined ? { command: fallback.command } : {}),
          }),
        ];
    const created: RexBlock[] = [];
    for (const leaf of leaves) {
      const id = next("blk");
      const blk: RexBlock = {
        id,
        sessionId: session.id,
        windowId,
        ...(leaf.label !== undefined ? { label: leaf.label } : {}),
        flavor: leaf.flavor,
        ...(leaf.cwd !== undefined ? { cwd: leaf.cwd } : {}),
        ...(leaf.command !== undefined ? { command: [...leaf.command] } : {}),
      };
      created.push(blk);
      buffers.set(id, leaf.initialInput ? [leaf.initialInput] : []);
    }
    return created;
  };

  const service: RexShape = {
    whoami: () =>
      Effect.sync(() => {
        const first = [...sessions.values()][0];
        const firstBlock = first?.blocks[0];
        return {
          ...(first ? { sessionId: first.id } : {}),
          ...(firstBlock ? { blockId: firstBlock.id } : {}),
          server: "memory",
        };
      }),

    listSessions: () => Effect.sync(() => [...sessions.values()]),

    inspectSession: (session) => Effect.sync(() => resolveSession(session)),

    newSession: (opts) =>
      Effect.sync(() => {
        const id = next("sess");
        const winId = next("win");
        const blkId = next("blk");
        const blk: RexBlock = {
          id: blkId,
          sessionId: id,
          windowId: winId,
          flavor: RexLayout.TERMINAL_FLAVOR,
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: [...opts.command] } : {}),
        };
        const win: RexWindow = {
          id: winId,
          sessionId: id,
          title: opts.name,
          focusedBlockId: blkId,
          blockIds: [blkId],
        };
        const session: RexSession = {
          id,
          name: opts.name,
          ...(opts.host !== undefined ? { host: opts.host } : {}),
          activeWindowId: winId,
          windows: [win],
          blocks: [blk],
        };
        sessions.set(id, session);
        buffers.set(blkId, []);
        recordEvent("session.created", { sessionId: id, windowId: winId, blockId: blkId });
        return session;
      }),

    killSession: (sessionRef) =>
      Effect.sync(() => {
        const target = resolveSession(sessionRef);
        if (target) {
          sessions.delete(target.id);
          recordEvent("session.killed", { sessionId: target.id });
        }
      }),

    newWindow: (opts) =>
      Effect.sync(() => {
        const session = ensureSession(opts.session, opts.host);
        const winId = next("win");
        const createdBlocks = createBlocksFromLayout(session, winId, opts.layout, {
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: opts.command } : {}),
        });
        const focusedBlockId = createdBlocks[0]?.id;
        const win: RexWindow = {
          id: winId,
          sessionId: session.id,
          title: opts.title,
          ...(focusedBlockId !== undefined ? { focusedBlockId } : {}),
          blockIds: createdBlocks.map((b) => b.id),
        };
        const updated: RexSession = {
          ...session,
          activeWindowId: winId,
          windows: [...session.windows, win],
          blocks: [...session.blocks, ...createdBlocks],
        };
        sessions.set(session.id, updated);
        recordEvent("window.created", {
          sessionId: session.id,
          windowId: winId,
          ...(focusedBlockId !== undefined ? { blockId: focusedBlockId } : {}),
        });
        return win;
      }),

    split: (opts) =>
      Effect.sync(() => {
        const session = ensureSession(opts.session, opts.host);
        const winId = session.activeWindowId ?? session.windows[0]?.id ?? next("win");
        const blkId = next("blk");
        const blk: RexBlock = {
          id: blkId,
          sessionId: session.id,
          windowId: winId,
          flavor: RexLayout.TERMINAL_FLAVOR,
          ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
          ...(opts.command !== undefined ? { command: [...opts.command] } : {}),
        };
        buffers.set(blkId, []);
        const updatedWindows = session.windows.map((w) =>
          w.id === winId ? { ...w, focusedBlockId: blkId, blockIds: [...w.blockIds, blkId] } : w,
        );
        sessions.set(session.id, {
          ...session,
          windows: updatedWindows,
          blocks: [...session.blocks, blk],
        });
        recordEvent("block.split", {
          sessionId: session.id,
          windowId: winId,
          blockId: blkId,
          payload: { direction: opts.direction },
        });
        return blk;
      }),

    newLayer: (opts) =>
      Effect.sync(() => {
        const session = ensureSession(opts.session, opts.host);
        const winId = session.activeWindowId ?? session.windows[0]?.id ?? next("win");
        const createdBlocks = createBlocksFromLayout(session, winId, opts.layout);
        const primary = createdBlocks[0]!;
        sessions.set(session.id, {
          ...session,
          blocks: [...session.blocks, ...createdBlocks],
        });
        recordEvent("layer.created", {
          sessionId: session.id,
          windowId: winId,
          blockId: primary.id,
          payload: { title: opts.title ?? "" },
        });
        return primary;
      }),

    focus: (target) =>
      Effect.sync(() => {
        focusedTarget = target;
        recordEvent("focus.changed", { payload: { target } });
      }),

    zoom: (blockId, on) =>
      Effect.sync(() => {
        if (on) zoomedBlocks.add(blockId);
        else zoomedBlocks.delete(blockId);
        recordEvent("block.zoom", { blockId, payload: { on } });
      }),

    send: (blockId, text, opts) =>
      Effect.sync(() => {
        const buf = buffers.get(blockId) ?? [];
        buf.push(opts?.enter ? `${text}\n` : text);
        buffers.set(blockId, buf);
        recordEvent("block.send", { blockId, payload: { text, enter: Boolean(opts?.enter) } });
      }),

    sendKey: (blockId, key) =>
      Effect.sync(() => {
        const buf = buffers.get(blockId) ?? [];
        buf.push(`<key:${key}>`);
        buffers.set(blockId, buf);
        recordEvent("block.key", { blockId, payload: { key } });
      }),

    capture: (blockId, opts) =>
      Effect.sync(() => {
        const raw = (buffers.get(blockId) ?? []).join("");
        return opts?.trim ? raw.trim() : raw;
      }),

    doLua: (script) =>
      Effect.sync(() => {
        luaCalls.push(script);
        recordEvent("lua.executed", { payload: { script } });
        return "";
      }),

    apiCall: (method, args) =>
      Effect.sync(() => {
        recordEvent("api.call", { payload: { method, args: args ?? {} } });
        return { ok: true, method };
      }),

    configCheck: () => Effect.sync(() => ({ ok: true, output: "memory rex config check: ok" })),

    configReload: () =>
      Effect.sync(() => {
        reloadCount += 1;
        recordEvent("config.reloaded", { payload: { reloadCount } });
      }),

    events: (opts) =>
      Stream.fromIterable(
        opts?.session ? eventsLog.filter((e) => e.sessionId === opts.session) : [...eventsLog],
      ),
  };

  return {
    service,
    state: () => ({
      sessions,
      buffers,
      eventsLog,
      focusedTarget,
      zoomedBlocks,
      luaCalls,
      reloadCount,
    }),
  };
};

export const memory = () => Layer.sync(Rex, () => makeMemoryRex().service);
