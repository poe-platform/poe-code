// zlib status codes shared by the synchronous and asynchronous adapters.
export const Z_OK = 0;
export const Z_STREAM_END = 1;
export const Z_STREAM_ERROR = -2;
export const Z_DATA_ERROR = -3;
export const Z_BUF_ERROR = -5;

export type ByteSource = AsyncIterable<Uint8Array>;

export class CodecError extends Error {
  readonly code: "invalid-package" | "resource-limit";
  constructor(message: string) {
    super(message);
    this.name = "CodecError";
    this.code = message.includes("limit") ? "resource-limit" : "invalid-package";
  }
}

export interface CodecRuntime {
  yieldTurn(signal: AbortSignal): Promise<void>;
  readBytes(source: ByteSource, signal: AbortSignal): AsyncGenerator<Uint8Array>;
  diagnostic(error: unknown): unknown;
}

let taskChannel: MessageChannel | undefined;
const pendingTurns: (() => void)[] = [];

/** Yield a task turn without nested timer clamping in Node or browsers. */
export function yieldEventLoop(): Promise<void> {
  return new Promise<void>(resolve => {
    const immediate = (globalThis as typeof globalThis & {
      setImmediate?: (callback: () => void) => unknown;
    }).setImmediate;
    if (typeof immediate === "function") immediate(resolve);
    else if (typeof MessageChannel === "function") {
      if (!taskChannel) {
        // One port queue preserves registration order across concurrent callers.
        const channel = taskChannel = new MessageChannel();
        channel.port1.onmessage = () => {
          const resume = pendingTurns.shift()!;
          if (!pendingTurns.length) {
            channel.port1.onmessage = null;
            channel.port1.close();
            channel.port2.close();
            taskChannel = undefined;
          }
          resume();
        };
      }
      pendingTurns.push(resolve);
      taskChannel.port2.postMessage(undefined);
    } else setTimeout(resolve, 0);
  });
}

export const defaultRuntime: CodecRuntime = {
  async yieldTurn(signal) {
    signal.throwIfAborted();
    await yieldEventLoop();
    signal.throwIfAborted();
  },
  async *readBytes(source, signal) {
    signal.throwIfAborted();
    for await (const bytes of source) {
      signal.throwIfAborted();
      if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected byte chunks");
      yield bytes;
    }
    signal.throwIfAborted();
  },
  diagnostic(error) {
    return error instanceof Error ? new CodecError(error.message) : error;
  }
};
