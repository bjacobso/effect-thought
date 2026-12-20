import { Data } from "effect";

export class ThoughtError extends Data.TaggedError("ThoughtError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export class TriageError extends Data.TaggedError("TriageError")<{
  readonly message: string;
  readonly strategy?: string;
  readonly cause?: unknown;
}> {}

export class ThreadStoreError extends Data.TaggedError("ThreadStoreError")<{
  readonly message: string;
  readonly threadId?: string;
  readonly cause?: unknown;
}> {}

export class OrbError extends Data.TaggedError("OrbError")<{
  readonly message: string;
  readonly orbId?: string;
  readonly kind?: string;
  readonly cause?: unknown;
}> {}

export class PlaybookError extends Data.TaggedError("PlaybookError")<{
  readonly message: string;
  readonly playbookId?: string;
  readonly step?: string;
  readonly cause?: unknown;
}> {}

export class RexError extends Data.TaggedError("RexError")<{
  readonly message: string;
  readonly command?: readonly string[];
  readonly exitCode?: number;
  readonly stderr?: string;
  readonly cause?: unknown;
}> {}

export class MuxError extends Data.TaggedError("MuxError")<{
  readonly message: string;
  readonly backend: string;
  readonly command?: readonly string[];
  readonly exitCode?: number;
  readonly stderr?: string;
  readonly cause?: unknown;
}> {}

export class TuiError extends Data.TaggedError("TuiError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type HarnessError =
  | ThoughtError
  | TriageError
  | ThreadStoreError
  | OrbError
  | PlaybookError
  | RexError
  | MuxError
  | TuiError;
