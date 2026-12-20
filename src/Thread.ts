import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Context, Effect, Layer, Schema } from "effect";
import { ThreadStoreError } from "./Errors.js";
import * as Orb from "./Orb.js";
import * as Thought from "./Thought.js";

export const ThreadStatus = Schema.Literals(["active", "waiting", "idle", "done", "archived"]);
export type ThreadStatus = typeof ThreadStatus.Type;

export const RexBinding = Schema.Struct({
  sessionId: Schema.optionalKey(Schema.String),
  sessionName: Schema.optionalKey(Schema.String),
  windowId: Schema.optionalKey(Schema.String),
  windowName: Schema.optionalKey(Schema.String),
  blockId: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
});
export type RexBinding = typeof RexBinding.Type;

export const MuxBinding = Schema.Struct({
  backend: Schema.NonEmptyString,
  workspaceId: Schema.optionalKey(Schema.String),
  workspaceName: Schema.optionalKey(Schema.String),
  tabId: Schema.optionalKey(Schema.String),
  tabName: Schema.optionalKey(Schema.String),
  paneId: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
});
export type MuxBinding = typeof MuxBinding.Type;

export const ThreadEvent = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: Schema.Literals(["thought", "triage", "playbook", "agent", "note", "status", "fork"]),
  summary: Schema.String,
  at: Schema.String,
  thoughtId: Schema.optionalKey(Schema.String),
  data: Schema.Record(Schema.String, Schema.Unknown),
});
export type ThreadEvent = typeof ThreadEvent.Type;

/**
 * A `Thread` is the persistent unit of work modeled after Amp threads:
 * it links captured thoughts, triage rationale, an isolated `Orb`, an active playbook/agent,
 * and its live Rex session/window/block coordinates.
 */
export const Thread = Schema.Struct({
  id: Schema.NonEmptyString,
  slug: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  summary: Schema.String,
  status: ThreadStatus,
  tags: Schema.Array(Schema.String),
  orb: Orb.Orb,
  playbook: Schema.optionalKey(Schema.String),
  agent: Schema.optionalKey(Schema.String),
  parentThreadId: Schema.optionalKey(Schema.String),
  mux: Schema.optionalKey(MuxBinding),
  rex: RexBinding,
  events: Schema.Array(ThreadEvent),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  metadata: Schema.Record(Schema.String, Schema.Unknown),
});
export type Thread = typeof Thread.Type;

export interface ThreadFilter {
  readonly status?: readonly ThreadStatus[];
  readonly tag?: string;
  readonly playbook?: string;
  readonly includeArchived?: boolean;
  readonly query?: string;
}

export interface CreateThreadInput {
  readonly id?: string;
  readonly slug?: string;
  readonly title: string;
  readonly summary?: string;
  readonly status?: ThreadStatus;
  readonly tags?: readonly string[];
  readonly orb: Orb.Orb;
  readonly playbook?: string;
  readonly agent?: string;
  readonly parentThreadId?: string;
  readonly mux?: MuxBinding;
  readonly rex?: RexBinding;
  readonly events?: readonly ThreadEvent[];
  readonly metadata?: Record<string, unknown>;
}

/** Generate an Amp-style thread ID (`T-...`). */
export const nextId = (): string => `T-${crypto.randomUUID()}`;

export const nextEventId = (): string => `ev_${crypto.randomUUID().slice(0, 10)}`;

export const make = (input: CreateThreadInput): Thread => {
  const now = new Date().toISOString();
  const id = input.id ?? nextId();
  const slug = input.slug ?? Thought.slugify(input.title);
  return {
    id,
    slug,
    title: input.title,
    summary: input.summary ?? input.title,
    status: input.status ?? "active",
    tags: [...(input.tags ?? [])],
    orb: input.orb,
    ...(input.playbook !== undefined ? { playbook: input.playbook } : {}),
    ...(input.agent !== undefined ? { agent: input.agent } : {}),
    ...(input.parentThreadId !== undefined ? { parentThreadId: input.parentThreadId } : {}),
    ...(input.mux !== undefined ? { mux: { ...input.mux } } : {}),
    rex: { ...input.rex },
    events: [...(input.events ?? [])],
    createdAt: now,
    updatedAt: now,
    metadata: { ...input.metadata },
  };
};

export const makeEvent = (
  kind: ThreadEvent["kind"],
  summary: string,
  options: {
    readonly thoughtId?: string;
    readonly data?: Record<string, unknown>;
    readonly at?: string;
  } = {},
): ThreadEvent => ({
  id: nextEventId(),
  kind,
  summary,
  at: options.at ?? new Date().toISOString(),
  ...(options.thoughtId !== undefined ? { thoughtId: options.thoughtId } : {}),
  data: { ...options.data },
});

export interface ThreadStoreShape {
  readonly list: (filter?: ThreadFilter) => Effect.Effect<readonly Thread[], ThreadStoreError>;
  readonly get: (id: string) => Effect.Effect<Thread | undefined, ThreadStoreError>;
  readonly findBySlug: (slug: string) => Effect.Effect<Thread | undefined, ThreadStoreError>;
  readonly save: (thread: Thread) => Effect.Effect<Thread, ThreadStoreError>;
  readonly delete: (id: string) => Effect.Effect<boolean, ThreadStoreError>;
  readonly appendEvent: (id: string, event: ThreadEvent) => Effect.Effect<Thread, ThreadStoreError>;
}

export class ThreadStore extends Context.Service<ThreadStore, ThreadStoreShape>()(
  "effect-thought/ThreadStore",
) {}

export const layer = (store: ThreadStoreShape) => Layer.succeed(ThreadStore, store);

const matchesFilter = (thread: Thread, filter?: ThreadFilter): boolean => {
  if (!filter) return thread.status !== "archived";
  if (!filter.includeArchived && !filter.status && thread.status === "archived") {
    return false;
  }
  if (filter.status && filter.status.length > 0 && !filter.status.includes(thread.status)) {
    return false;
  }
  if (filter.tag && !thread.tags.some((t) => t.toLowerCase() === filter.tag?.toLowerCase())) {
    return false;
  }
  if (filter.playbook && thread.playbook !== filter.playbook) {
    return false;
  }
  if (filter.query && filter.query.trim().length > 0) {
    const q = filter.query.toLowerCase();
    const haystack = [
      thread.id,
      thread.slug,
      thread.title,
      thread.summary,
      ...thread.tags,
      thread.orb.cwd,
      thread.orb.branch ?? "",
    ]
      .join(" ")
      .toLowerCase();
    if (!haystack.includes(q)) return false;
  }
  return true;
};

const sortByUpdatedDesc = (threads: Thread[]): Thread[] =>
  threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

export const makeMemoryStore = (initial: readonly Thread[] = []): ThreadStoreShape => {
  const entries = new Map<string, Thread>();
  for (const thread of initial) {
    entries.set(thread.id, structuredClone(thread));
  }

  return {
    list: (filter) =>
      Effect.sync(() =>
        sortByUpdatedDesc(
          [...entries.values()]
            .filter((t) => matchesFilter(t, filter))
            .map((t) => structuredClone(t)),
        ),
      ),
    get: (id) =>
      Effect.sync(() => {
        const found = entries.get(id);
        return found ? structuredClone(found) : undefined;
      }),
    findBySlug: (slug) =>
      Effect.sync(() => {
        const target = slug.toLowerCase();
        for (const thread of entries.values()) {
          if (thread.slug.toLowerCase() === target || thread.id.toLowerCase() === target) {
            return structuredClone(thread);
          }
        }
        return undefined;
      }),
    save: (thread) =>
      Effect.sync(() => {
        const stored: Thread = {
          ...structuredClone(thread),
          updatedAt: new Date().toISOString(),
        };
        entries.set(stored.id, stored);
        return structuredClone(stored);
      }),
    delete: (id) => Effect.sync(() => entries.delete(id)),
    appendEvent: (id, event) =>
      Effect.suspend(() => {
        const current = entries.get(id);
        if (!current) {
          return Effect.fail(
            new ThreadStoreError({ message: `Thread not found: ${id}`, threadId: id }),
          );
        }
        const updated: Thread = {
          ...structuredClone(current),
          events: [...current.events, structuredClone(event)],
          updatedAt: event.at,
        };
        entries.set(id, updated);
        return Effect.succeed(structuredClone(updated));
      }),
  };
};

export const memory = (initial: readonly Thread[] = []) =>
  Layer.sync(ThreadStore, () => makeMemoryStore(initial));

const StoreFile = Schema.Struct({
  version: Schema.Int,
  threads: Schema.Array(Thread),
});
const decodeStoreFile = Schema.decodeUnknownSync(StoreFile);

/**
 * Persistent JSON-file backed `ThreadStore` using atomic rename writes.
 */
export const jsonFile = (filePath: string) =>
  Layer.sync(ThreadStore, (): ThreadStoreShape => {
    const resolvedPath = path.resolve(filePath);

    const readAll = async (): Promise<Thread[]> => {
      try {
        const raw = await fs.readFile(resolvedPath, "utf8");
        const parsed = decodeStoreFile(JSON.parse(raw));
        return [...parsed.threads];
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code === "ENOENT") return [];
        throw error;
      }
    };

    const writeAll = async (threads: readonly Thread[]): Promise<void> => {
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      const tmp = `${resolvedPath}.${process.pid}.${crypto.randomUUID().slice(0, 6)}.tmp`;
      const payload = JSON.stringify({ version: 1, threads }, null, 2);
      await fs.writeFile(tmp, payload, "utf8");
      await fs.rename(tmp, resolvedPath);
    };

    const wrap = <A>(message: string, fn: () => Promise<A>, threadId?: string) =>
      Effect.tryPromise({
        try: fn,
        catch: (cause) =>
          new ThreadStoreError({
            message: `${message}: ${String(cause)}`,
            ...(threadId !== undefined ? { threadId } : {}),
            cause,
          }),
      });

    return {
      list: (filter) =>
        wrap("Failed to list threads", async () => {
          const all = await readAll();
          return sortByUpdatedDesc(all.filter((t) => matchesFilter(t, filter)));
        }),
      get: (id) =>
        wrap(
          `Failed to load thread ${id}`,
          async () => {
            const all = await readAll();
            return all.find((t) => t.id === id);
          },
          id,
        ),
      findBySlug: (slug) =>
        wrap(`Failed to find thread by slug ${slug}`, async () => {
          const all = await readAll();
          const target = slug.toLowerCase();
          return all.find((t) => t.slug.toLowerCase() === target || t.id.toLowerCase() === target);
        }),
      save: (thread) =>
        wrap(
          `Failed to save thread ${thread.id}`,
          async () => {
            const all = await readAll();
            const updated: Thread = { ...thread, updatedAt: new Date().toISOString() };
            const idx = all.findIndex((t) => t.id === thread.id);
            if (idx >= 0) {
              all[idx] = updated;
            } else {
              all.push(updated);
            }
            await writeAll(all);
            return updated;
          },
          thread.id,
        ),
      delete: (id) =>
        wrap(
          `Failed to delete thread ${id}`,
          async () => {
            const all = await readAll();
            const next = all.filter((t) => t.id !== id);
            if (next.length === all.length) return false;
            await writeAll(next);
            return true;
          },
          id,
        ),
      appendEvent: (id, event) =>
        Effect.flatMap(
          wrap(
            `Failed to append event to thread ${id}`,
            async () => {
              const all = await readAll();
              const idx = all.findIndex((t) => t.id === id);
              if (idx < 0) return undefined;
              const current = all[idx]!;
              const updated: Thread = {
                ...current,
                events: [...current.events, event],
                updatedAt: event.at,
              };
              all[idx] = updated;
              await writeAll(all);
              return updated;
            },
            id,
          ),
          (updated) =>
            updated
              ? Effect.succeed(updated)
              : Effect.fail(
                  new ThreadStoreError({ message: `Thread not found: ${id}`, threadId: id }),
                ),
        ),
    };
  });
