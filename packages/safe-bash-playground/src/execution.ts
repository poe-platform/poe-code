import { browserLimits, createFilesystemHost, encodeWorkerFailure, decodeWorkerFailure, type FuseFileSystem } from "./engine/index.js";
import { browserWorkerRuntime } from "./engine/workers.mjs";
import type { BrowserWorkerResource } from "./engine/workers.mjs";
import type { ExecutionMessage, PageMessage } from "./execution-protocol.js";
import type { RunResult } from "./session.js";

export function executeInWorker(
  fs: FuseFileSystem,
  command: string,
  cwd: string,
  help: string,
  onState: (cwd: string) => void,
  signal?: AbortSignal
): Promise<RunResult> {
  if (new TextEncoder().encode(command).length > 16 * 1024) {
    return Promise.resolve({ stdout: "", stderr: "Shell source exceeds 16 KiB\n", exitCode: 1 });
  }
  return new Promise((resolve) => {
    const controller = new AbortController();
    const filesystem = createFilesystemHost(fs, controller.signal, { handles: 64, readBytes: 64 * 1024 });
    const scopes = new Map<number, AbortController>();
    const pulls = new Map<number, { resolve(value: IteratorResult<Uint8Array>): void; reject(error: unknown): void }>();
    let nextPull = 0, requests = 0;
    const scopeFor = (identity: number) => {
      let scope = scopes.get(identity);
      if (!scope) { scope = new AbortController(); scopes.set(identity, scope); }
      return scope;
    };
    const auxiliary = new Map<number, BrowserWorkerResource>();
    let worker: Worker | undefined;
    let finished = false;
    let started = false;
    const output = { stdout: "", stderr: "" };
    const decoders = { stdout: new TextDecoder(), stderr: new TextDecoder() };
    let outputBytes = 0;
    const timeout = setTimeout(() => fail("Shell worker exceeded the 5-second deadline", 124), 5000);
    async function finish(result: RunResult): Promise<void> {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      controller.abort();
      for (const request of pulls.values()) request.reject(controller.signal.reason);
      pulls.clear(); scopes.clear();
      let cleanupFailure: { error: unknown } | undefined;
      try { worker?.terminate(); }
      catch (error) { cleanupFailure ??= { error }; }
      for (const resource of auxiliary.values()) {
        try { resource.close(); }
        catch (error) { cleanupFailure ??= { error }; }
      }
      auxiliary.clear();
      try { await filesystem.close(); }
      catch (error) { cleanupFailure ??= { error }; }
      if (result.exitCode !== 0 || !cleanupFailure) resolve(result);
      else {
        let message: string;
        try { message = cleanupFailure.error instanceof Error ? cleanupFailure.error.message : String(cleanupFailure.error); }
        catch { message = "Unknown cleanup failure"; }
        resolve({
          stdout: result.stdout,
          stderr: `${result.stderr}${result.stderr && !result.stderr.endsWith("\n") ? "\n" : ""}Filesystem cleanup failed: ${message}\n`,
          exitCode: 1
        });
      }
    }
    const fail = (error: unknown, exitCode = 1): void => {
      if (finished) return;
      output.stdout += decoders.stdout.decode();
      output.stderr += decoders.stderr.decode();
      void finish({
        stdout: output.stdout,
        stderr: `${output.stderr}${output.stderr && !output.stderr.endsWith("\n") ? "\n" : ""}${error instanceof Error ? error.message : String(error)}\n`,
        exitCode
      });
    };
    const cancel = (): void => fail("Command cancelled", 130);
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) {
      cancel();
      return;
    }
    const send = (message: PageMessage): void => {
      if (!finished) worker?.postMessage(message);
    };
    const receive = async (event: MessageEvent<ExecutionMessage>): Promise<void> => {
      if (finished) return;
      const message = event.data;
      try {
        if (message.kind === "ready") {
          if (started) throw new Error("Duplicate worker startup");
          started = true;
          send({ kind: "start", command, cwd, help, filesystem: filesystem.data });
        } else if (!started) {
          throw new Error("Worker message before startup");
        } else if (message.kind === "output") {
          if ((message.stream !== "stdout" && message.stream !== "stderr") || !(message.bytes instanceof Uint8Array)) {
            throw new Error("Invalid worker output");
          }
          if (outputBytes + message.bytes.byteLength > browserLimits.maxOutputBytes!) {
            throw new Error("Worker output limit exceeded");
          }
          outputBytes += message.bytes.byteLength;
          output[message.stream] += decoders[message.stream].decode(message.bytes, { stream: true });
        } else if (message.kind === "failure") {
          fail(message.error);
        } else if (message.kind === "result") {
          if (!message.result || typeof message.result.stdout !== "string" ||
              typeof message.result.stderr !== "string" || !Number.isInteger(message.result.exitCode)) {
            throw new Error("Invalid worker result");
          }
          await finish(message.result);
        } else if (message.kind === "state") {
          onState(message.cwd);
        } else if (message.kind === "fs-cancel") {
          scopeFor(message.scope).abort();
        } else if (message.kind === "fs-release") {
          scopes.delete(message.scope);
        } else if (message.kind === "source-reply") {
          const request = pulls.get(message.identity);
          pulls.delete(message.identity);
          if (message.failed) request?.reject(decodeWorkerFailure(message.error));
          else request?.resolve(message.value!);
        } else if (message.kind === "fs") {
          const cleanup = ["forget", "release", "releasedir", "destroy", "cleanup.close"].includes(message.method);
          if (!cleanup && requests >= 64) throw new Error("Filesystem request limit exceeded");
          requests++;
          try {
            const signal = message.scope === undefined ? controller.signal : AbortSignal.any([controller.signal, scopeFor(message.scope).signal]);
            const value = await filesystem.invoke(message.method, message.args, signal, source => ({
              [Symbol.asyncIterator]() {
                const pull = (operation: "next" | "return"): Promise<IteratorResult<Uint8Array>> => {
                  signal.throwIfAborted();
                  const identity = ++nextPull;
                  return new Promise((resolve, reject) => {
                    const aborted = () => { pulls.delete(identity); reject(signal.reason); };
                    signal.addEventListener("abort", aborted, { once: true });
                    pulls.set(identity, {
                      resolve(value) { signal.removeEventListener("abort", aborted); resolve(value); },
                      reject(error) { signal.removeEventListener("abort", aborted); reject(error); },
                    });
                    send({ kind: "source-call", identity, source, operation });
                  });
                };
                return { next: () => pull("next"), return: () => pull("return") };
              },
            }));
            send({ kind: "fs-result", identity: message.identity, value });
          } catch (error) {
            send({ kind: "fs-result", identity: message.identity, failed: true, error: encodeWorkerFailure(error) });
          } finally { requests--; }
        } else if (message.kind === "aux-create") {
          if (auxiliary.size >= 4 || auxiliary.has(message.identity)) throw new Error("Auxiliary worker limit exceeded");
          const resource = browserWorkerRuntime.create(message.worker, message.data);
          auxiliary.set(message.identity, resource);
          resource.worker.addEventListener("message", (event) => send({ kind: "aux-event", identity: message.identity, event: "message", value: event.data }));
          resource.worker.addEventListener("messageerror", () => send({ kind: "aux-event", identity: message.identity, event: "messageerror", value: undefined }));
          resource.worker.addEventListener("error", (event) => {
            event.preventDefault();
            send({ kind: "aux-event", identity: message.identity, event: "error", value: event.message });
            resource.close();
            auxiliary.delete(message.identity);
          });
        } else if (message.kind === "aux-message") {
          auxiliary.get(message.identity)?.worker.postMessage(message.value);
        } else if (message.kind === "aux-close") {
          auxiliary.get(message.identity)?.close();
          auxiliary.delete(message.identity);
        } else {
          throw new Error("Unknown execution worker message");
        }
      } catch (error) {
        fail(error);
      }
    };
    try {
      worker = new Worker(new URL("./execution-worker.ts", import.meta.url), { type: "module", name: "safe-bash-execution" });
      worker.addEventListener("message", (event) => { void receive(event); });
      worker.addEventListener("error", (event) => {
        event.preventDefault();
        fail(new Error(event.message || "Execution worker failed"));
      });
      worker.addEventListener("messageerror", () => fail(new Error("Execution worker message could not be decoded")));
    } catch (error) {
      fail(error);
    }
  });
}
