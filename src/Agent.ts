import { Schema } from "effect";

export const PromptDeliveryMode = Schema.Literals([
  "positional",
  "flag",
  "initial-input",
  "rex-input",
]);
export type PromptDeliveryMode = typeof PromptDeliveryMode.Type;

export const ResumeRuleSpec = Schema.Struct({
  name: Schema.NonEmptyString,
  /** Set `false` to explicitly disable a built-in Rex resume rule. */
  disabled: Schema.optionalKey(Schema.Boolean),
  /** Restrict automatic resume to one or more directories. */
  dir: Schema.optionalKey(Schema.String),
  /** Full resume command tokens for custom (non-built-in) agents; `{{uuid}}` / `{{id}}` expand to Rex matchers. */
  command: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Optional prefix passed to `rex.match.uuid{ prefix = ... }` when `{{uuid}}` is used. */
  uuidPrefix: Schema.optionalKey(Schema.String),
});
export type ResumeRuleSpec = typeof ResumeRuleSpec.Type;

/**
 * Pluggable agent runner specification (Claude Code, Codex, Amp, OpenCode, or any CLI).
 */
export const AgentSpec = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  command: Schema.NonEmptyString,
  args: Schema.Array(Schema.String),
  promptMode: PromptDeliveryMode,
  promptFlag: Schema.optionalKey(Schema.String),
  resumeArgs: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.Record(Schema.String, Schema.String),
  resumeRule: Schema.optionalKey(ResumeRuleSpec),
});
export type AgentSpec = typeof AgentSpec.Type;

export interface AgentInvocation {
  readonly command: readonly string[];
  readonly initialInput?: string;
  readonly postLaunchInput?: string;
  readonly env: Record<string, string>;
}

export interface BuildInvocationOptions {
  readonly prompt?: string;
  readonly threadId?: string;
  readonly resume?: boolean;
  readonly extraArgs?: readonly string[];
  readonly env?: Record<string, string>;
}

/**
 * Build the concrete command argv and optional terminal input for launching an agent inside Rex.
 */
export const buildInvocation = (
  spec: AgentSpec,
  options: BuildInvocationOptions = {},
): AgentInvocation => {
  const argv: string[] = [spec.command, ...spec.args];

  if (options.resume && spec.resumeArgs) {
    for (const arg of spec.resumeArgs) {
      argv.push(options.threadId ? arg.replaceAll("{{threadId}}", options.threadId) : arg);
    }
  }

  if (options.extraArgs) {
    argv.push(...options.extraArgs);
  }

  let initialInput: string | undefined;
  let postLaunchInput: string | undefined;

  if (options.prompt && options.prompt.trim().length > 0) {
    switch (spec.promptMode) {
      case "positional": {
        argv.push(options.prompt);
        break;
      }
      case "flag": {
        if (spec.promptFlag) {
          argv.push(spec.promptFlag, options.prompt);
        } else {
          argv.push(options.prompt);
        }
        break;
      }
      case "initial-input": {
        initialInput = `${options.prompt}\n`;
        break;
      }
      case "rex-input": {
        postLaunchInput = options.prompt;
        break;
      }
    }
  }

  return {
    command: argv,
    ...(initialInput !== undefined ? { initialInput } : {}),
    ...(postLaunchInput !== undefined ? { postLaunchInput } : {}),
    env: { ...spec.env, ...options.env },
  };
};

export const custom = (
  spec: Omit<AgentSpec, "args" | "env" | "promptMode"> & {
    readonly args?: readonly string[];
    readonly env?: Record<string, string>;
    readonly promptMode?: PromptDeliveryMode;
  },
): AgentSpec => ({
  ...spec,
  args: [...(spec.args ?? [])],
  promptMode: spec.promptMode ?? "positional",
  env: { ...spec.env },
});

/** Built-in agent runner presets. */
export const claude: AgentSpec = custom({
  id: "claude",
  name: "Claude Code",
  command: "claude",
  promptMode: "positional",
  resumeArgs: ["--resume", "{{threadId}}"],
  resumeRule: { name: "claude" },
});

export const codex: AgentSpec = custom({
  id: "codex",
  name: "Codex CLI",
  command: "codex",
  promptMode: "positional",
  resumeArgs: ["resume", "{{threadId}}"],
  resumeRule: { name: "codex" },
});

export const amp: AgentSpec = custom({
  id: "amp",
  name: "Amp",
  command: "amp",
  promptMode: "rex-input",
  resumeArgs: ["threads", "continue", "{{threadId}}"],
  resumeRule: {
    name: "amp",
    command: ["amp", "threads", "continue", "{{uuid}}"],
    uuidPrefix: "T-",
  },
});

export const opencode: AgentSpec = custom({
  id: "opencode",
  name: "OpenCode",
  command: "opencode",
  promptMode: "flag",
  promptFlag: "--prompt",
  resumeRule: { name: "opencode" },
});

export const shell: AgentSpec = custom({
  id: "shell",
  name: "Interactive Shell",
  command: process.env["SHELL"] ?? "/bin/zsh",
  promptMode: "initial-input",
});

export const presets = {
  claude,
  codex,
  amp,
  opencode,
  shell,
} as const;
