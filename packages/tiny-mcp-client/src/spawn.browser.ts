import type { Readable, Writable, ProcessSignal } from "./stream.browser.js";
export interface SpawnOptions {
  cwd?: string | undefined;
  env?: Record<string, string | undefined> | undefined;
  stdio?: readonly "pipe"[];
}
export interface ChildProcessWithoutNullStreams {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable & { on(event: "data", listener: (chunk: unknown) => void): Readable };
  readonly exitCode: number | null;
  readonly signalCode: ProcessSignal | null;
  readonly killed: boolean;
  once(event: "exit", listener: (code: number | null, signal: ProcessSignal | null) => void): this;
  once(event: "error", listener: (error: Error) => void): this;
  kill(signal?: ProcessSignal): boolean;
}

/** Portable hosts can supply a process adapter through StdioTransportOptions.spawn. */
export const spawn: (command: string, args: ReadonlyArray<string>, options: SpawnOptions) => ChildProcessWithoutNullStreams = () => {
  throw new TypeError("This host requires an explicit MCP process adapter; use HTTP or supply spawn.");
};
