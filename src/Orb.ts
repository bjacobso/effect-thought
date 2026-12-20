import { execFile } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { promisify } from "node:util";
import { Context, Effect, Layer, Schema } from "effect";
import { OrbError } from "./Errors.js";
import * as Thought from "./Thought.js";

const execFileAsync = promisify(execFile);

export const OrbKind = Schema.Literals(["local", "worktree", "rex-host", "sandbox", "custom"]);
export type OrbKind = typeof OrbKind.Type;

export const OrbStatus = Schema.Literals(["creating", "ready", "sleeping", "archived"]);
export type OrbStatus = typeof OrbStatus.Type;

/**
 * An `Orb` is an Amp-Orb-inspired isolated workspace/execution unit that a `Thread` runs in.
 * It can be backed by a local directory, an isolated git worktree, a remote Rex server host,
 * or any custom sandbox/VM provider.
 */
export const Orb = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  kind: OrbKind,
  cwd: Schema.String,
  host: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  baseBranch: Schema.optionalKey(Schema.String),
  rexSessionId: Schema.optionalKey(Schema.String),
  env: Schema.Record(Schema.String, Schema.String),
  status: OrbStatus,
  createdAt: Schema.String,
  lastActiveAt: Schema.String,
  metadata: Schema.Record(Schema.String, Schema.Unknown),
});
export type Orb = typeof Orb.Type;

export const OrbSpec = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  kind: OrbKind,
  cwd: Schema.optionalKey(Schema.String),
  repoRoot: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String),
  baseBranch: Schema.optionalKey(Schema.String),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  metadata: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export type OrbSpec = typeof OrbSpec.Type;

export const nextId = (): string => `orb_${crypto.randomUUID().slice(0, 12)}`;

export const localSpec = (cwd: string, options: Omit<OrbSpec, "kind" | "cwd"> = {}): OrbSpec => ({
  kind: "local",
  cwd,
  ...options,
});

export const worktreeSpec = (
  repoRoot: string,
  options: Omit<OrbSpec, "kind" | "repoRoot"> = {},
): OrbSpec => ({
  kind: "worktree",
  repoRoot,
  ...options,
});

export const rexHostSpec = (
  host: string,
  options: Omit<OrbSpec, "kind" | "host"> = {},
): OrbSpec => ({
  kind: "rex-host",
  host,
  ...options,
});

export interface OrbProviderShape {
  readonly provision: (spec: OrbSpec) => Effect.Effect<Orb, OrbError>;
  readonly wake: (orb: Orb) => Effect.Effect<Orb, OrbError>;
  readonly sleep: (orb: Orb) => Effect.Effect<Orb, OrbError>;
  readonly destroy: (orb: Orb) => Effect.Effect<void, OrbError>;
  readonly inspect: (id: string) => Effect.Effect<Orb | undefined, OrbError>;
}

export class OrbProvider extends Context.Service<OrbProvider, OrbProviderShape>()(
  "effect-thought/OrbProvider",
) {}

export const layer = (provider: OrbProviderShape) => Layer.succeed(OrbProvider, provider);

export const makeMemoryProvider = (): OrbProviderShape => {
  const orbs = new Map<string, Orb>();
  return {
    provision: (spec) =>
      Effect.sync(() => {
        const now = new Date().toISOString();
        const id = nextId();
        const name = spec.name ?? Thought.slugify(spec.branch ?? spec.cwd ?? id);
        const cwd =
          spec.cwd ??
          (spec.kind === "worktree" && spec.repoRoot
            ? path.join(spec.repoRoot, ".worktrees", name)
            : process.cwd());
        const orb: Orb = {
          id,
          name,
          kind: spec.kind,
          cwd,
          ...(spec.host !== undefined ? { host: spec.host } : {}),
          ...(spec.branch !== undefined ? { branch: spec.branch } : {}),
          ...(spec.baseBranch !== undefined ? { baseBranch: spec.baseBranch } : {}),
          env: { ...spec.env },
          status: "ready",
          createdAt: now,
          lastActiveAt: now,
          metadata: { ...spec.metadata },
        };
        orbs.set(id, orb);
        return orb;
      }),
    wake: (orb) =>
      Effect.sync(() => {
        const updated: Orb = {
          ...orb,
          status: "ready",
          lastActiveAt: new Date().toISOString(),
        };
        orbs.set(orb.id, updated);
        return updated;
      }),
    sleep: (orb) =>
      Effect.sync(() => {
        const updated: Orb = {
          ...orb,
          status: "sleeping",
          lastActiveAt: new Date().toISOString(),
        };
        orbs.set(orb.id, updated);
        return updated;
      }),
    destroy: (orb) =>
      Effect.sync(() => {
        orbs.delete(orb.id);
      }),
    inspect: (id) => Effect.sync(() => orbs.get(id)),
  };
};

export const memory = Layer.sync(OrbProvider, makeMemoryProvider);

export interface LocalProviderOptions {
  readonly createMissingDir?: boolean;
}

export const makeLocalProvider = (options: LocalProviderOptions = {}): OrbProviderShape => {
  const orbs = new Map<string, Orb>();
  return {
    provision: (spec) =>
      Effect.tryPromise({
        try: async () => {
          const cwd = path.resolve(spec.cwd ?? spec.repoRoot ?? process.cwd());
          if (options.createMissingDir) {
            await fs.mkdir(cwd, { recursive: true });
          }
          const now = new Date().toISOString();
          const id = nextId();
          const name = spec.name ?? path.basename(cwd);
          const orb: Orb = {
            id,
            name,
            kind: spec.kind,
            cwd,
            ...(spec.host !== undefined ? { host: spec.host } : {}),
            ...(spec.branch !== undefined ? { branch: spec.branch } : {}),
            ...(spec.baseBranch !== undefined ? { baseBranch: spec.baseBranch } : {}),
            env: { ...spec.env },
            status: "ready",
            createdAt: now,
            lastActiveAt: now,
            metadata: { ...spec.metadata },
          };
          orbs.set(id, orb);
          return orb;
        },
        catch: (cause) =>
          new OrbError({
            message: `Failed to provision local orb: ${String(cause)}`,
            kind: spec.kind,
            cause,
          }),
      }),
    wake: (orb) =>
      Effect.sync(() => {
        const updated: Orb = { ...orb, status: "ready", lastActiveAt: new Date().toISOString() };
        orbs.set(orb.id, updated);
        return updated;
      }),
    sleep: (orb) =>
      Effect.sync(() => {
        const updated: Orb = { ...orb, status: "sleeping", lastActiveAt: new Date().toISOString() };
        orbs.set(orb.id, updated);
        return updated;
      }),
    destroy: (orb) =>
      Effect.sync(() => {
        orbs.delete(orb.id);
      }),
    inspect: (id) => Effect.sync(() => orbs.get(id)),
  };
};

export const local = (options: LocalProviderOptions = {}) =>
  Layer.sync(OrbProvider, () => makeLocalProvider(options));

export interface WorktreeProviderOptions {
  /** Base folder for created worktrees. Defaults to `<repoRoot>-worktrees`. */
  readonly worktreeRoot?: string;
  /** Prefix for newly created git branches. Defaults to `thought/`. */
  readonly branchPrefix?: string;
}

export const makeWorktreeProvider = (options: WorktreeProviderOptions = {}): OrbProviderShape => {
  const orbs = new Map<string, Orb>();
  const prefix = options.branchPrefix ?? "thought/";
  return {
    provision: (spec) =>
      Effect.tryPromise({
        try: async () => {
          const repoRoot = path.resolve(spec.repoRoot ?? spec.cwd ?? process.cwd());
          const slug = Thought.slugify(spec.name ?? spec.branch ?? nextId());
          const branch = spec.branch ?? `${prefix}${slug}`;
          const baseRoot = options.worktreeRoot ?? `${repoRoot}-worktrees`;
          const worktreeDir = spec.cwd ? path.resolve(spec.cwd) : path.join(baseRoot, slug);
          await fs.mkdir(path.dirname(worktreeDir), { recursive: true });

          const args = ["worktree", "add", "-b", branch, worktreeDir];
          if (spec.baseBranch) {
            args.push(spec.baseBranch);
          }

          await execFileAsync("git", args, { cwd: repoRoot });

          const now = new Date().toISOString();
          const id = nextId();
          const orb: Orb = {
            id,
            name: spec.name ?? slug,
            kind: "worktree",
            cwd: worktreeDir,
            branch,
            ...(spec.baseBranch !== undefined ? { baseBranch: spec.baseBranch } : {}),
            ...(spec.host !== undefined ? { host: spec.host } : {}),
            env: { ...spec.env },
            status: "ready",
            createdAt: now,
            lastActiveAt: now,
            metadata: { repoRoot, ...spec.metadata },
          };
          orbs.set(id, orb);
          return orb;
        },
        catch: (cause) =>
          new OrbError({
            message: `Failed to create git worktree orb: ${String(cause)}`,
            kind: "worktree",
            cause,
          }),
      }),
    wake: (orb) =>
      Effect.sync(() => {
        const updated: Orb = { ...orb, status: "ready", lastActiveAt: new Date().toISOString() };
        orbs.set(orb.id, updated);
        return updated;
      }),
    sleep: (orb) =>
      Effect.sync(() => {
        const updated: Orb = { ...orb, status: "sleeping", lastActiveAt: new Date().toISOString() };
        orbs.set(orb.id, updated);
        return updated;
      }),
    destroy: (orb) =>
      Effect.tryPromise({
        try: async () => {
          const repoRoot =
            typeof orb.metadata["repoRoot"] === "string"
              ? orb.metadata["repoRoot"]
              : path.dirname(orb.cwd);
          await execFileAsync("git", ["worktree", "remove", "--force", orb.cwd], {
            cwd: repoRoot,
          });
          orbs.delete(orb.id);
        },
        catch: (cause) =>
          new OrbError({
            message: `Failed to remove git worktree orb ${orb.id}: ${String(cause)}`,
            orbId: orb.id,
            kind: "worktree",
            cause,
          }),
      }),
    inspect: (id) => Effect.sync(() => orbs.get(id)),
  };
};

export const worktree = (options: WorktreeProviderOptions = {}) =>
  Layer.sync(OrbProvider, () => makeWorktreeProvider(options));

/**
 * Route orb operations across multiple providers keyed by `OrbKind`, falling back to `fallback`.
 */
export const router = (
  providers: Partial<Record<OrbKind, OrbProviderShape>>,
  fallback: OrbProviderShape = makeLocalProvider(),
): OrbProviderShape => {
  const resolve = (kind: OrbKind): OrbProviderShape => providers[kind] ?? fallback;
  return {
    provision: (spec) => resolve(spec.kind).provision(spec),
    wake: (orb) => resolve(orb.kind).wake(orb),
    sleep: (orb) => resolve(orb.kind).sleep(orb),
    destroy: (orb) => resolve(orb.kind).destroy(orb),
    inspect: (id) =>
      Effect.gen(function* () {
        for (const provider of Object.values(providers)) {
          if (!provider) continue;
          const found = yield* provider.inspect(id);
          if (found) return found;
        }
        return yield* fallback.inspect(id);
      }),
  };
};

export const routed = (
  providers: Partial<Record<OrbKind, OrbProviderShape>>,
  fallback?: OrbProviderShape,
) => Layer.sync(OrbProvider, () => router(providers, fallback));
