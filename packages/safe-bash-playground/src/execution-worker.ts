import { Shell, browserCommands, browserLimits, createFilesystemClient, decodeWorkerFailure, encodeWorkerFailure } from "./engine/index.js";
import { browserWorkerRuntime } from "./engine/workers.mjs";
import type { ExecutionMessage, PageMessage } from "./execution-protocol.js";

const pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
type Source = { bytes: AsyncIterable<Uint8Array>; iterator?: AsyncIterator<Uint8Array>; closed?: boolean };
const sources = new Map<number, Source>();
const auxiliary = new Map<number, EventTarget>();
let nextIdentity = 0;
let started = false;
const send = (message: ExecutionMessage): void => globalThis.postMessage(message);

browserWorkerRuntime.create = (worker, data) => {
  if (auxiliary.size >= 4) throw new Error("Auxiliary worker limit exceeded");
  const identity = ++nextIdentity;
  const target = new EventTarget();
  auxiliary.set(identity, target);
  send({ kind: "aux-create", identity, worker, data });
  return {
    worker: Object.assign(target, {
      postMessage(value: unknown) {
        send({ kind: "aux-message", identity, value });
      }
    }),
    close() {
      auxiliary.delete(identity);
      send({ kind: "aux-close", identity });
    }
  };
};

globalThis.addEventListener("message", async (event: MessageEvent<PageMessage>) => {
  const message = event.data;
  if (message.kind === "fs-result") {
    const operation = pending.get(message.identity);
    pending.delete(message.identity);
    if (message.failed) operation?.reject(decodeWorkerFailure(message.error));
    else operation?.resolve(message.value);
  } else if (message.kind === "source-call") {
    try {
      const source = sources.get(message.source);
      if (!source) throw new Error("Unknown publication source");
      if (source.closed) { send({ kind: "source-reply", identity: message.identity, value: { done: true, value: undefined } }); return; }
      source.iterator ??= source.bytes[Symbol.asyncIterator]();
      if (message.operation === "return") source.closed = true;
      const value = message.operation === "next" ? await source.iterator.next()
        : await source.iterator.return?.() ?? { done: true, value: undefined };
      if (value.done) source.closed = true;
      send({ kind: "source-reply", identity: message.identity, value });
    } catch (error) { send({ kind: "source-reply", identity: message.identity, failed: true, error: encodeWorkerFailure(error) }); }
  } else if (message.kind === "aux-event") {
    const target = auxiliary.get(message.identity);
    if (message.event === "error") {
      target?.dispatchEvent(Object.assign(new Event("error", { cancelable: true }), { message: String(message.value) }));
    } else {
      target?.dispatchEvent(new MessageEvent(message.event, { data: message.value }));
    }
  } else if (message.kind === "start" && !started) {
    started = true;
    const fs = createFilesystemClient(message.filesystem, async (method, args, signal, receive) => {
      signal?.throwIfAborted();
      const cleanup = ["forget", "release", "releasedir", "destroy", "cleanup.close"].includes(method);
      if (!cleanup && pending.size >= 64) throw new Error("Filesystem request limit exceeded");
      const identity = ++nextIdentity;
      const cancel = () => send({ kind: "fs-cancel", scope: identity });
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const value = await new Promise((resolve, reject) => {
          pending.set(identity, { resolve, reject });
          try { send({ kind: "fs", identity, method, args, ...(signal ? { scope: identity } : {}) }); }
          catch (error) { pending.delete(identity); reject(error); }
        });
        receive?.(value);
        if (!["write", "append", "publish", "publishSymlink"].includes(method)) signal?.throwIfAborted();
        return value;
      } catch (error) { signal?.throwIfAborted(); throw error; }
      finally {
        signal?.removeEventListener("abort", cancel);
        if (signal) send({ kind: "fs-release", scope: identity });
      }
    }, bytes => {
      const id = ++nextIdentity;
      const source: Source = { bytes };
      sources.set(id, source);
      return { id, async close() {
        sources.delete(id);
        if (!source.closed) { source.closed = true; await source.iterator?.return?.(); }
      } };
    });
    const shell = new Shell({ fs, cwd: message.cwd, env: { HOME: "/home" }, limits: browserLimits }).use(browserCommands());
    shell.register({
      name: "help",
      description: "Show playground commands, examples, and resource limits",
      async execute(context) {
        await context.stdout.write(new TextEncoder().encode(message.help));
        return { exitCode: 0 };
      }
    });
    let result;
    try {
      const executed = await shell.exec(message.command, {
        cwd: message.cwd,
        stdout: { write: async bytes => send({ kind: "output", stream: "stdout", bytes }) },
        stderr: { write: async bytes => send({ kind: "output", stream: "stderr", bytes }) },
        onCwd: (cwd) => send({ kind: "state", cwd }),
        onRootState: ({ cwd }) => send({ kind: "state", cwd })
      });
      result = { stdout: executed.stdout, stderr: executed.stderr, exitCode: executed.exitCode };
    } catch (error) {
      send({ kind: "failure", error: error instanceof Error ? error.message : String(error) });
      return;
    } finally {
      await shell.dispose();
    }
    send({ kind: "result", result });
  }
});
send({ kind: "ready" });
