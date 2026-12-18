import type { FilesystemData } from "./engine/index.js";
import type { RunResult } from "./session.js";

export type PageMessage =
  | { kind: "start"; command: string; cwd: string; help: string; filesystem: FilesystemData }
  | { kind: "fs-result"; identity: number; value?: unknown; failed?: boolean; error?: unknown }
  | { kind: "source-call"; identity: number; source: number; operation: "next" | "return" }
  | { kind: "aux-event"; identity: number; event: "message" | "messageerror" | "error"; value: unknown };

export type ExecutionMessage =
  | { kind: "ready" }
  | { kind: "output"; stream: "stdout" | "stderr"; bytes: Uint8Array }
  | { kind: "failure"; error: string }
  | { kind: "state"; cwd: string }
  | { kind: "result"; result: RunResult }
  | { kind: "fs"; identity: number; method: string; args: unknown[]; scope?: number }
  | { kind: "fs-cancel"; scope: number }
  | { kind: "fs-release"; scope: number }
  | { kind: "source-reply"; identity: number; value?: IteratorResult<Uint8Array>; failed?: boolean; error?: unknown }
  | { kind: "aux-create"; identity: number; worker: string; data: unknown }
  | { kind: "aux-message"; identity: number; value: unknown }
  | { kind: "aux-close"; identity: number };
