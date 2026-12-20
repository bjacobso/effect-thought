import * as Agent from "./Agent.js";

export const TERMINAL_FLAVOR = "com.superlogical.terminal.shell";

export interface BlockNode {
  readonly _tag: "Block";
  readonly flavor: string;
  readonly label?: string;
  readonly command?: readonly string[];
  readonly shell?: string;
  readonly cwd?: string;
  readonly initialInput?: string;
  readonly keepOpen?: boolean;
  readonly env?: Record<string, string>;
}

export interface HorizontalSplitNode {
  readonly _tag: "Horizontal";
  readonly ratio: number;
  readonly first: LayoutNode;
  readonly second: LayoutNode;
}

export interface VerticalSplitNode {
  readonly _tag: "Vertical";
  readonly ratio: number;
  readonly first: LayoutNode;
  readonly second: LayoutNode;
}

export type LayoutNode = BlockNode | HorizontalSplitNode | VerticalSplitNode;

export interface TerminalBlockOptions {
  readonly label?: string;
  readonly command?: readonly string[];
  readonly shell?: string;
  readonly cwd?: string;
  readonly initialInput?: string;
  readonly keepOpen?: boolean;
  readonly env?: Record<string, string>;
}

export const block = (flavor: string, options: TerminalBlockOptions = {}): BlockNode => ({
  _tag: "Block",
  flavor,
  ...options,
});

export const terminal = (options: TerminalBlockOptions = {}): BlockNode =>
  block(TERMINAL_FLAVOR, options);

export const agent = (
  spec: Agent.AgentSpec,
  options: Omit<TerminalBlockOptions, "command" | "initialInput"> &
    Agent.BuildInvocationOptions = {},
): BlockNode => {
  const invocation = Agent.buildInvocation(spec, {
    ...(options.prompt !== undefined ? { prompt: options.prompt } : {}),
    ...(options.threadId !== undefined ? { threadId: options.threadId } : {}),
    ...(options.resume !== undefined ? { resume: options.resume } : {}),
    ...(options.extraArgs !== undefined ? { extraArgs: options.extraArgs } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  });
  return terminal({
    label: options.label ?? spec.id,
    command: invocation.command,
    ...(options.shell !== undefined ? { shell: options.shell } : {}),
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(invocation.initialInput !== undefined ? { initialInput: invocation.initialInput } : {}),
    ...(options.keepOpen !== undefined ? { keepOpen: options.keepOpen } : { keepOpen: true }),
    env: invocation.env,
  });
};

export const horizontal = (
  ratio: number,
  first: LayoutNode,
  second: LayoutNode,
): HorizontalSplitNode => ({
  _tag: "Horizontal",
  ratio: Math.min(0.95, Math.max(0.05, ratio)),
  first,
  second,
});

export const vertical = (
  ratio: number,
  first: LayoutNode,
  second: LayoutNode,
): VerticalSplitNode => ({
  _tag: "Vertical",
  ratio: Math.min(0.95, Math.max(0.05, ratio)),
  first,
  second,
});

/**
 * Evenly split a non-empty list of layouts along the chosen axis.
 */
export const stack = (
  axis: "horizontal" | "vertical",
  nodes: readonly [LayoutNode, ...LayoutNode[]],
): LayoutNode => {
  const split = axis === "horizontal" ? horizontal : vertical;
  let current: LayoutNode = nodes[nodes.length - 1]!;
  for (let i = nodes.length - 2; i >= 0; i--) {
    const remaining = nodes.length - i;
    current = split(Number((1 / remaining).toFixed(3)), nodes[i]!, current);
  }
  return current;
};

/** Collect every leaf `BlockNode` in traversal order. */
export const blocks = (node: LayoutNode): BlockNode[] => {
  switch (node._tag) {
    case "Block":
      return [node];
    case "Horizontal":
    case "Vertical":
      return [...blocks(node.first), ...blocks(node.second)];
  }
};

/** Transform all leaf blocks inside a layout tree. */
export const mapBlocks = (node: LayoutNode, fn: (leaf: BlockNode) => BlockNode): LayoutNode => {
  switch (node._tag) {
    case "Block":
      return fn(node);
    case "Horizontal":
      return {
        ...node,
        first: mapBlocks(node.first, fn),
        second: mapBlocks(node.second, fn),
      };
    case "Vertical":
      return {
        ...node,
        first: mapBlocks(node.first, fn),
        second: mapBlocks(node.second, fn),
      };
  }
};

/** Apply a default `cwd` to any block in the tree that does not specify one. */
export const withDefaultCwd = (node: LayoutNode, cwd: string): LayoutNode =>
  mapBlocks(node, (leaf) => (leaf.cwd ? leaf : { ...leaf, cwd }));

const luaString = (value: string): string =>
  `"${value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t")}"`;

/**
 * Compile a `LayoutNode` tree into Rex's `rex.layout.*` Lua expression.
 */
export const toLua = (node: LayoutNode, indent = 0): string => {
  const pad = "  ".repeat(indent);
  const innerPad = "  ".repeat(indent + 1);
  switch (node._tag) {
    case "Block": {
      const optionParts: string[] = [];
      if (node.command && node.command.length > 0) {
        optionParts.push(`command = { ${node.command.map(luaString).join(", ")} }`);
      }
      if (node.shell !== undefined) {
        optionParts.push(`shell = ${luaString(node.shell)}`);
      }
      if (node.cwd !== undefined) {
        optionParts.push(`cwd = ${luaString(node.cwd)}`);
      }
      if (node.initialInput !== undefined) {
        optionParts.push(`initial_input = ${luaString(node.initialInput)}`);
      }
      if (node.keepOpen !== undefined) {
        optionParts.push(`exit = { on_completion = ${node.keepOpen ? "false" : "true"} }`);
      }
      if (optionParts.length === 0) {
        return `rex.layout.block{ flavor = ${luaString(node.flavor)} }`;
      }
      return `rex.layout.block{ flavor = ${luaString(node.flavor)}, options = { ${optionParts.join(", ")} } }`;
    }
    case "Horizontal":
      return [
        `rex.layout.horizontal(${node.ratio},`,
        `${innerPad}${toLua(node.first, indent + 1)},`,
        `${innerPad}${toLua(node.second, indent + 1)}`,
        `${pad})`,
      ].join("\n");
    case "Vertical":
      return [
        `rex.layout.vertical(${node.ratio},`,
        `${innerPad}${toLua(node.first, indent + 1)},`,
        `${innerPad}${toLua(node.second, indent + 1)}`,
        `${pad})`,
      ].join("\n");
  }
};

/**
 * Compile a `LayoutNode` tree into the JSON structure expected by Rex control API methods
 * (`session.new_window`, `session.new_layer`, `session.new_split`).
 */
export const toApiJson = (node: LayoutNode): Record<string, unknown> => {
  switch (node._tag) {
    case "Block": {
      const options: Record<string, unknown> = {};
      if (node.command && node.command.length > 0) options["command"] = [...node.command];
      if (node.shell !== undefined) options["shell"] = node.shell;
      if (node.cwd !== undefined) options["cwd"] = node.cwd;
      if (node.initialInput !== undefined) options["initial_input"] = node.initialInput;
      if (node.keepOpen !== undefined) {
        options["exit"] = { on_completion: !node.keepOpen };
      }
      return {
        type: "block",
        flavor: node.flavor,
        ...(node.label !== undefined ? { label: node.label } : {}),
        ...(Object.keys(options).length > 0 ? { options } : {}),
      };
    }
    case "Horizontal":
      return {
        type: "horizontal",
        ratio: node.ratio,
        first: toApiJson(node.first),
        second: toApiJson(node.second),
      };
    case "Vertical":
      return {
        type: "vertical",
        ratio: node.ratio,
        first: toApiJson(node.first),
        second: toApiJson(node.second),
      };
  }
};
