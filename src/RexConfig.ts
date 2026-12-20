import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Effect } from "effect";
import type * as Agent from "./Agent.js";
import { RexError } from "./Errors.js";
import * as RexLayout from "./RexLayout.js";

export type LuaScalar = string | number | boolean | null;
export type LuaValue = LuaScalar | readonly LuaValue[] | { readonly [key: string]: LuaValue };

export interface LuaRawExpr {
  readonly _tag: "LuaRaw";
  readonly code: string;
}

export const rawLua = (code: string): LuaRawExpr => ({ _tag: "LuaRaw", code });

export type LuaSettingValue = LuaValue | LuaRawExpr;

export type RexIcon =
  | "document"
  | "folder"
  | "branch"
  | "terminal"
  | "code"
  | "server"
  | "database"
  | "package"
  | "globe"
  | "link"
  | "person"
  | "tag"
  | "clock"
  | "star"
  | "gear"
  | "plus";

export interface KeyBinding {
  readonly key: string;
  readonly action: string;
  readonly args?: Record<string, LuaValue>;
  readonly mode?: string;
}

export interface UnbindRule {
  readonly key?: string;
  readonly target?: string;
  readonly mode?: string;
}

export interface KeyMode {
  readonly name: string;
  readonly exclusive?: boolean;
  readonly bindings: readonly KeyBinding[];
}

export interface HostConfig {
  readonly label: string;
  readonly endpoints: readonly string[];
  readonly id?: string;
  readonly icon?: RexIcon;
}

export type ActionArgType =
  | "string"
  | "string?"
  | "number"
  | "number?"
  | "integer"
  | "integer?"
  | "boolean"
  | "boolean?"
  | "object"
  | "object?"
  | "array"
  | "array?"
  | "any"
  | "any?";

export type ActionStep =
  | {
      readonly _tag: "OpenLayer";
      readonly layout: RexLayout.LayoutNode;
      readonly title?: string;
    }
  | {
      readonly _tag: "OpenWindow";
      readonly title?: string;
      readonly layout: RexLayout.LayoutNode;
    }
  | {
      readonly _tag: "OpenSplit";
      readonly direction: "horizontal" | "vertical";
      readonly layout: RexLayout.LayoutNode;
    }
  | {
      readonly _tag: "QueueClientAction";
      readonly action: string;
      readonly args?: Record<string, LuaValue>;
    }
  | {
      readonly _tag: "NativeThoughtPrompt";
      readonly title: string;
      readonly placeholder?: string;
      readonly confirm?: string;
      readonly cliCommand: readonly string[];
      readonly playbooks?: readonly {
        readonly id: string;
        readonly title: string;
        readonly subtitle?: string;
        readonly icon?: RexIcon;
      }[];
    }
  | {
      readonly _tag: "ExecCommand";
      readonly argv: readonly string[];
      readonly cwd?: string;
    }
  | {
      readonly _tag: "RawLua";
      readonly code: string;
    };

export interface CustomAction {
  readonly name: string;
  readonly title: string;
  readonly description?: string;
  readonly category?: string;
  readonly keywords?: string;
  readonly args?: Record<string, ActionArgType>;
  readonly repeats?: boolean;
  readonly steps: readonly ActionStep[];
}

export interface RexConfig {
  readonly requires: readonly string[];
  readonly settings: readonly { readonly key: string; readonly value: LuaSettingValue }[];
  readonly hosts: readonly HostConfig[];
  readonly unbinds: readonly UnbindRule[];
  readonly modes: readonly KeyMode[];
  readonly actions: readonly CustomAction[];
  readonly bindings: readonly KeyBinding[];
  readonly rawSnippets: readonly string[];
}

export const empty: RexConfig = {
  requires: [],
  settings: [],
  hosts: [],
  unbinds: [],
  modes: [],
  actions: [],
  bindings: [],
  rawSnippets: [],
};

export const make = (partial: Partial<RexConfig> = {}): RexConfig => ({
  requires: [...(partial.requires ?? [])],
  settings: [...(partial.settings ?? [])],
  hosts: [...(partial.hosts ?? [])],
  unbinds: [...(partial.unbinds ?? [])],
  modes: [...(partial.modes ?? [])],
  actions: [...(partial.actions ?? [])],
  bindings: [...(partial.bindings ?? [])],
  rawSnippets: [...(partial.rawSnippets ?? [])],
});

export const merge = (...configs: readonly RexConfig[]): RexConfig => ({
  requires: configs.flatMap((c) => c.requires),
  settings: configs.flatMap((c) => c.settings),
  hosts: configs.flatMap((c) => c.hosts),
  unbinds: configs.flatMap((c) => c.unbinds),
  modes: configs.flatMap((c) => c.modes),
  actions: configs.flatMap((c) => c.actions),
  bindings: configs.flatMap((c) => c.bindings),
  rawSnippets: configs.flatMap((c) => c.rawSnippets),
});

export const bind = (
  key: string,
  action: string,
  args?: Record<string, LuaValue>,
  mode?: string,
): RexConfig =>
  make({
    bindings: [
      {
        key,
        action,
        ...(args !== undefined ? { args } : {}),
        ...(mode !== undefined ? { mode } : {}),
      },
    ],
  });

export const mode = (
  name: string,
  bindings: readonly KeyBinding[],
  options: { readonly exclusive?: boolean } = {},
): RexConfig =>
  make({
    modes: [
      {
        name,
        ...(options.exclusive !== undefined ? { exclusive: options.exclusive } : {}),
        bindings: [...bindings],
      },
    ],
  });

export const action = (def: CustomAction): RexConfig => make({ actions: [def] });

export const host = (def: HostConfig): RexConfig => make({ hosts: [def] });

export const set = (key: string, value: LuaSettingValue): RexConfig =>
  make({ settings: [{ key, value }] });

/**
 * Generate Rex `resume.trust.*` settings from `Agent.AgentSpec` entries.
 */
export const resumeRulesForAgents = (agents: readonly Agent.AgentSpec[]): RexConfig => {
  const settings: { readonly key: string; readonly value: LuaSettingValue }[] = [];
  for (const spec of agents) {
    const rule = spec.resumeRule;
    if (!rule) continue;
    if (rule.disabled) {
      settings.push({ key: `resume.trust.${rule.name}`, value: false });
      continue;
    }
    if (rule.command && rule.command.length > 0) {
      const cmdItems = rule.command.map((part) => {
        if (part === "{{uuid}}") {
          return rule.uuidPrefix
            ? `rex.match.uuid{ prefix = ${encodeLuaString(rule.uuidPrefix)} }`
            : "rex.match.uuid";
        }
        if (part === "{{id}}") {
          return "rex.match.id";
        }
        return encodeLuaString(part);
      });
      const fields = [`command = { ${cmdItems.join(", ")} }`];
      if (rule.dir !== undefined) {
        fields.push(`dir = ${encodeLuaString(rule.dir)}`);
      }
      settings.push({
        key: `resume.trust.${rule.name}`,
        value: rawLua(`{ ${fields.join(", ")} }`),
      });
      continue;
    }
    if (rule.dir !== undefined) {
      settings.push({ key: `resume.trust.${rule.name}.dir`, value: rule.dir });
    }
  }
  return make({ settings });
};

export interface ThoughtLauncherOptions {
  /** Key shortcut to open the thought capture harness (e.g. `cmd+shift+space` or `ctrl+g>t`). */
  readonly key?: string;
  /** Rex custom action name (snake_case). Defaults to `thought_capture`. */
  readonly actionName?: string;
  /** Command palette title. Defaults to `Capture Thought`. */
  readonly title?: string;
  /** How to open the prompt UI inside Rex. Defaults to `floating`. */
  readonly presentation?: "floating" | "split" | "window" | "native-palette";
  /** Split direction when `presentation` is `split`. Defaults to `vertical`. */
  readonly splitDirection?: "horizontal" | "vertical";
  /** Command argv that launches your custom prompt TUI (or CLI when using `native-palette`). */
  readonly command: readonly string[];
  /** Working directory for the launched prompt TUI. */
  readonly cwd?: string;
  /** Optional playbook options shown when using `native-palette`. */
  readonly playbooks?: readonly {
    readonly id: string;
    readonly title: string;
    readonly subtitle?: string;
    readonly icon?: RexIcon;
  }[];
}

/**
 * High-level builder that wires a Rex shortcut + Command Palette action to launch
 * your custom prompt-input TUI (in a floating Rex layer, split, or tab) or native `rex.ui` palette.
 */
export const thoughtLauncher = (options: ThoughtLauncherOptions): RexConfig => {
  const actionName = options.actionName ?? "thought_capture";
  const title = options.title ?? "Capture Thought";
  const presentation = options.presentation ?? "floating";

  const paneLayout = RexLayout.terminal({
    label: actionName,
    command: options.command,
    shell: "none",
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    keepOpen: false,
  });

  let step: ActionStep;
  switch (presentation) {
    case "floating":
      step = { _tag: "OpenLayer", layout: paneLayout, title };
      break;
    case "window":
      step = { _tag: "OpenWindow", title, layout: paneLayout };
      break;
    case "split":
      step = {
        _tag: "OpenSplit",
        direction: options.splitDirection ?? "vertical",
        layout: paneLayout,
      };
      break;
    case "native-palette":
      step = {
        _tag: "NativeThoughtPrompt",
        title,
        placeholder: "Type a thought, /playbook, @thread, or #tag...",
        confirm: "Triage Thought",
        cliCommand: options.command,
        ...(options.playbooks !== undefined ? { playbooks: options.playbooks } : {}),
      };
      break;
  }

  return make({
    actions: [
      {
        name: actionName,
        title,
        description: "Open quick thought capture & meta-agent triage harness",
        category: "Thought",
        keywords: "thought triage orb thread agent prompt",
        args: { prompt: "string?" },
        steps: [step],
      },
    ],
    bindings: options.key ? [{ key: options.key, action: actionName }] : [],
  });
};

const LUA_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export const encodeLuaString = (value: string): string =>
  `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")}"`;

export const encodeLuaValue = (value: LuaSettingValue, indent = 0): string => {
  if (value === null) return "nil";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0";
  if (typeof value === "string") return encodeLuaString(value);
  if ("_tag" in value && value._tag === "LuaRaw" && typeof value.code === "string") {
    return value.code;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "{}";
    return `{ ${value.map((item) => encodeLuaValue(item, indent)).join(", ")} }`;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "{}";
  const parts = entries.map(([k, v]) => {
    const key = LUA_IDENT_RE.test(k) ? k : `[${encodeLuaString(k)}]`;
    return `${key} = ${encodeLuaValue(v, indent + 1)}`;
  });
  return `{ ${parts.join(", ")} }`;
};

const compileActionStep = (step: ActionStep): string[] => {
  switch (step._tag) {
    case "OpenLayer":
      return [
        "    rex.session.new_layer{",
        ...(step.title !== undefined ? [`      title = ${encodeLuaString(step.title)},`] : []),
        `      layout = ${RexLayout.toLua(step.layout, 3)},`,
        "    }",
      ];
    case "OpenWindow":
      return [
        "    rex.session.new_window{",
        ...(step.title !== undefined ? [`      title = ${encodeLuaString(step.title)},`] : []),
        `      layout = ${RexLayout.toLua(step.layout, 3)},`,
        "    }",
      ];
    case "OpenSplit":
      return [
        "    rex.session.new_split{",
        `      direction = ${encodeLuaString(step.direction)},`,
        `      layout = ${RexLayout.toLua(step.layout, 3)},`,
        "    }",
      ];
    case "QueueClientAction":
      return step.args
        ? [`    rex.client.queue(${encodeLuaString(step.action)}, ${encodeLuaValue(step.args)})`]
        : [`    rex.client.queue(${encodeLuaString(step.action)})`];
    case "ExecCommand": {
      const opts = step.cwd !== undefined ? `, { cwd = ${encodeLuaString(step.cwd)} }` : "";
      return [`    rex.exec(${encodeLuaValue(step.argv)}${opts})`];
    }
    case "NativeThoughtPrompt": {
      const lines: string[] = [
        `    local prompt = args.prompt or rex.ui.input{`,
        `      title = ${encodeLuaString(step.title)},`,
        ...(step.placeholder !== undefined
          ? [`      placeholder = ${encodeLuaString(step.placeholder)},`]
          : []),
        ...(step.confirm !== undefined
          ? [`      confirm = ${encodeLuaString(step.confirm)},`]
          : []),
        `    }`,
        `    if prompt == nil or prompt == "" then return end`,
      ];

      if (step.playbooks && step.playbooks.length > 0) {
        const items = [
          {
            id: "auto",
            title: "Auto-triage",
            subtitle: "Let harness pick thread or playbook",
            icon: "star" as RexIcon,
          },
          ...step.playbooks,
        ];
        lines.push(
          `    local chosen = rex.ui.pick{`,
          `      title = "Route thought",`,
          `      items = {`,
          ...items.map((item) => {
            const fields = [
              `id = ${encodeLuaString(item.id)}`,
              `title = ${encodeLuaString(item.title)}`,
              ...(item.subtitle !== undefined
                ? [`subtitle = ${encodeLuaString(item.subtitle)}`]
                : []),
              ...(item.icon !== undefined ? [`icon = ${encodeLuaString(item.icon)}`] : []),
            ];
            return `        { ${fields.join(", ")} },`;
          }),
          `      },`,
          `    }`,
          `    if chosen == nil then return end`,
          `    if chosen ~= "auto" and string.sub(prompt, 1, 1) ~= "/" then`,
          `      prompt = "/" .. chosen .. " " .. prompt`,
          `    end`,
        );
      }

      lines.push(
        `    local argv = ${encodeLuaValue(step.cliCommand)}`,
        `    table.insert(argv, "--submit")`,
        `    table.insert(argv, prompt)`,
        `    rex.exec(argv)`,
      );
      return lines;
    }
    case "RawLua":
      return step.code.split("\n").map((line) => (line.length > 0 ? `    ${line}` : ""));
  }
};

/**
 * Compile a typed `RexConfig` into a complete, formatted Rex `init.lua` file.
 */
export const compile = (config: RexConfig): string => {
  const sections: string[] = [
    "-- Generated by effect-thought (https://github.com/bjacobso/effect-thought)",
    "-- Validate with `rex config check` and apply with `rex config reload`.",
  ];

  if (config.requires.length > 0) {
    sections.push(config.requires.map((mod) => `require(${encodeLuaString(mod)})`).join("\n"));
  }

  if (config.settings.length > 0) {
    sections.push(
      [
        "-- Settings & resume rules",
        ...config.settings.map(
          (s) => `rex.set(${encodeLuaString(s.key)}, ${encodeLuaValue(s.value)})`,
        ),
      ].join("\n"),
    );
  }

  if (config.hosts.length > 0) {
    sections.push(
      [
        "-- Remote Rex hosts",
        ...config.hosts.map((h) => {
          const fields = [
            `  label = ${encodeLuaString(h.label)},`,
            h.endpoints.length === 1
              ? `  endpoint = ${encodeLuaString(h.endpoints[0]!)},`
              : `  endpoints = ${encodeLuaValue(h.endpoints)},`,
            ...(h.id !== undefined ? [`  id = ${encodeLuaString(h.id)},`] : []),
            ...(h.icon !== undefined ? [`  icon = ${encodeLuaString(h.icon)},`] : []),
          ];
          return `rex.host{\n${fields.join("\n")}\n}`;
        }),
      ].join("\n"),
    );
  }

  if (config.unbinds.length > 0) {
    sections.push(
      [
        "-- Unbindings",
        ...config.unbinds.map((u) => {
          if (u.mode && !u.key) {
            return `rex.unbind{ mode = ${encodeLuaString(u.mode)} }`;
          }
          const key = u.mode && u.key ? `${u.mode}/${u.key}` : (u.key ?? "");
          return u.target !== undefined
            ? `rex.unbind(${encodeLuaString(key)}, ${encodeLuaString(u.target)})`
            : `rex.unbind(${encodeLuaString(key)})`;
        }),
      ].join("\n"),
    );
  }

  if (config.actions.length > 0) {
    sections.push(
      [
        "-- Custom actions",
        ...config.actions.map((act) => {
          const fields: string[] = [
            `  name = ${encodeLuaString(act.name)},`,
            `  title = ${encodeLuaString(act.title)},`,
          ];
          if (act.description !== undefined) {
            fields.push(`  description = ${encodeLuaString(act.description)},`);
          }
          if (act.category !== undefined) {
            fields.push(`  category = ${encodeLuaString(act.category)},`);
          }
          if (act.keywords !== undefined) {
            fields.push(`  keywords = ${encodeLuaString(act.keywords)},`);
          }
          if (act.args !== undefined) {
            fields.push(`  args = ${encodeLuaValue(act.args)},`);
          }
          if (act.repeats !== undefined) {
            fields.push(`  repeats = ${act.repeats ? "true" : "false"},`);
          }
          const bodyLines = act.steps.flatMap(compileActionStep);
          fields.push(`  run = function(ctx, args)`, ...bodyLines, `  end,`);
          return `rex.action{\n${fields.join("\n")}\n}`;
        }),
      ].join("\n\n"),
    );
  }

  if (config.modes.length > 0) {
    sections.push(
      [
        "-- Key modes",
        ...config.modes.map((m) => {
          const modeDecl =
            m.exclusive !== undefined
              ? `rex.mode(${encodeLuaString(m.name)}, { exclusive = ${m.exclusive ? "true" : "false"} })`
              : `rex.mode(${encodeLuaString(m.name)})`;
          const modeBindings = m.bindings.map((b) => {
            const prefixed = `${m.name}/${b.key}`;
            return b.args
              ? `rex.bind(${encodeLuaString(prefixed)}, ${encodeLuaString(b.action)}, ${encodeLuaValue(b.args)})`
              : `rex.bind(${encodeLuaString(prefixed)}, ${encodeLuaString(b.action)})`;
          });
          return [modeDecl, ...modeBindings].join("\n");
        }),
      ].join("\n\n"),
    );
  }

  if (config.bindings.length > 0) {
    sections.push(
      [
        "-- Key bindings",
        ...config.bindings.map((b) => {
          const key = b.mode ? `${b.mode}/${b.key}` : b.key;
          return b.args
            ? `rex.bind(${encodeLuaString(key)}, ${encodeLuaString(b.action)}, ${encodeLuaValue(b.args)})`
            : `rex.bind(${encodeLuaString(key)}, ${encodeLuaString(b.action)})`;
        }),
      ].join("\n"),
    );
  }

  if (config.rawSnippets.length > 0) {
    sections.push(config.rawSnippets.join("\n\n"));
  }

  return `${sections.join("\n\n")}\n`;
};

/** Resolve the default Rex `init.lua` path respecting `REX_CONFIG` and `XDG_CONFIG_HOME`. */
export const defaultConfigPath = (): string => {
  if (process.env["REX_CONFIG"]) {
    return path.resolve(process.env["REX_CONFIG"]);
  }
  const xdg = process.env["XDG_CONFIG_HOME"];
  const base = xdg ? path.resolve(xdg) : path.join(os.homedir(), ".config");
  return path.join(base, "rex", "init.lua");
};

/** Write a compiled `RexConfig` to disk (`~/.config/rex/init.lua` by default). */
export const writeFile = (
  config: RexConfig,
  filePath: string = defaultConfigPath(),
): Effect.Effect<{ readonly path: string; readonly lua: string }, RexError> =>
  Effect.tryPromise({
    try: async () => {
      const lua = compile(config);
      const resolved = path.resolve(filePath);
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      await fs.writeFile(resolved, lua, "utf8");
      return { path: resolved, lua };
    },
    catch: (cause) =>
      new RexError({
        message: `Failed to write Rex config to ${filePath}: ${String(cause)}`,
        cause,
      }),
  });
