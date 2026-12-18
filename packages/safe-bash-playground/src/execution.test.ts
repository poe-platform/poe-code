import { onTestFinished, afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "./session.js";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath, createFilesystemClient, decodeWorkerFailure } from "./engine/index.js";
import { executeInWorker } from "./execution.js";
import { browserWorkerRuntime } from "./engine/workers.mjs";
import type { ExecutionMessage } from "./execution-protocol.js";
import { browserWorkerFixture } from "../test/browser-worker.js";
import { setTimeout as delay } from "node:timers/promises";

vi.mock("virtual:safe-bash-worker-sources", async () => {
  const { buildBrowserEngine } = await import("./engine/build-plugin.mjs");
  return { sources: (await buildBrowserEngine({ workersOnly: true })).workerSources };
});

vi.mock("./engine/index.js", async () => {
  const { buildBrowserEngine } = await import("./engine/build-plugin.mjs");
  const built = await buildBrowserEngine();
  return import(
    /* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(`const navigator = { language: "en-US" };\n${built.code}\n//# sourceURL=safe-bash-browser-execution.mjs`).toString("base64")}`
  );
});

const { buildBrowserEngine } = await import("./engine/build-plugin.mjs");
const executionSource = (await buildBrowserEngine({ entry: "../execution-worker.ts", minify: true })).code;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function controlledWorkers() {
  const workers: ControlledWorker[] = [];
  class ControlledWorker extends EventTarget {
    readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: unknown): void }>();
    postMessage = vi.fn(message => {
      if (message.kind !== "fs-result") return;
      const request = this.pending.get(message.identity);
      this.pending.delete(message.identity);
      if (message.failed) request?.reject(decodeWorkerFailure(message.error)); else request?.resolve(message.value);
    });
    filesystem() {
      const start = this.postMessage.mock.calls.find(([message]) => message.kind === "start")![0];
      return createFilesystemClient(start.filesystem, async (method, args, signal, receive) => {
        signal?.throwIfAborted();
        const identity = this.pending.size + 1;
        const value = await new Promise((resolve, reject) => {
          this.pending.set(identity, { resolve, reject });
          this.emit({ kind: "fs", identity, method, args });
        });
        receive?.(value); return value;
      });
    }
    terminate = vi.fn();
    constructor() {
      super();
      workers.push(this);
    }
    emit(message: ExecutionMessage) {
      this.dispatchEvent(new MessageEvent("message", { data: message }));
    }
  }
  vi.stubGlobal("Worker", ControlledWorker);
  return workers;
}

describe("dedicated playground execution", () => {
  it.each(["timeout", "error", "messageerror"])("retains streamed output on %s", async termination => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    const worker = workers[0]!;
    worker.emit({ kind: "ready" });
    const bytes = new TextEncoder().encode("progress 🌍");
    worker.emit({ kind: "output", stream: "stdout", bytes: bytes.slice(0, -2) });
    worker.emit({ kind: "output", stream: "stdout", bytes: bytes.slice(-2) });
    worker.emit({ kind: "output", stream: "stderr", bytes: new TextEncoder().encode("warning") });
    if (termination === "timeout") await vi.advanceTimersByTimeAsync(5000);
    else worker.dispatchEvent(Object.assign(new Event(termination, { cancelable: true }), { message: "worker crashed" }));
    expect(await running).toEqual({
      stdout: "progress 🌍",
      stderr: `warning\n${termination === "timeout" ? "Shell worker exceeded the 5-second deadline" : termination === "error" ? "worker crashed" : "Execution worker message could not be decoded"}\n`,
      exitCode: termination === "timeout" ? 124 : 1
    });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not duplicate streamed output on normal completion", async () => {
    const workers = controlledWorkers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    workers[0]!.emit({ kind: "ready" });
    workers[0]!.emit({ kind: "output", stream: "stdout", bytes: new TextEncoder().encode("kept") });
    workers[0]!.emit({ kind: "result", result: { stdout: "kept", stderr: "", exitCode: 0 } });
    expect(await running).toEqual({ stdout: "kept", stderr: "", exitCode: 0 });
  });

  it("preserves output when execution reports failure and rejects excessive output", async () => {
    const workers = controlledWorkers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    for (const oversized of [false, true]) {
      const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
      const worker = workers.at(-1)!;
      worker.emit({ kind: "ready" });
      worker.emit({ kind: "output", stream: "stdout", bytes: new TextEncoder().encode("kept") });
      if (oversized) worker.emit({ kind: "output", stream: "stderr", bytes: new Uint8Array(64 * 1024) });
      else worker.emit({ kind: "failure", error: "execution failed" });
      expect(await running).toEqual({ stdout: "kept", stderr: `${oversized ? "Worker output limit exceeded" : "execution failed"}\n`, exitCode: 1 });
    }
  });

  it("streams real shell output before hard termination and completes normally without duplication", async () => {
    const fixture = browserWorkerFixture(`${executionSource}
      const post = globalThis.postMessage;
      globalThis.postMessage = message => {
        post(message);
        if (message.kind === "output" && message.stream === "stderr" && message.bytes.byteLength > 0) {
          post({kind: "state", cwd: "/blocked"});
          while (true) {}
        }
      };
    `);
    vi.stubGlobal("Worker", fixture.Worker);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    let blocked!: () => void;
    const ready = new Promise<void>(resolve => { blocked = resolve; });
    try {
      const running = executeInWorker(filesystem, "printf 'progress 🌍'; printf warning >&2", "/", "help", cwd => {
        if (cwd === "/blocked") blocked();
      });
      await Promise.race([ready, running.then(result => { throw new Error(`Exited before blocking: ${result.stderr}`); })]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await running).toEqual({ stdout: "progress 🌍", stderr: "warning\nShell worker exceeded the 5-second deadline\n", exitCode: 124 });
      expect(await executeInWorker(filesystem, "printf recovered", "/", "help", vi.fn())).toEqual({ stdout: "recovered", stderr: "", exitCode: 0 });
    } finally {
      await fixture.close();
    }
  });

  it.each([0, 7])("settles result %s only after all retained cleanup drains despite close rejection", async exitCode => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const failedClose = vi.fn(async () => { throw new Error("retained cleanup failure"); });
    const heldClose = vi.fn(() => held);
    vi.spyOn(filesystem, "release").mockImplementationOnce(failedClose).mockImplementationOnce(heldClose);
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    let settled: Awaited<typeof running> | undefined;
    void running.then(result => { settled = result; });
    const worker = workers[0]!;
    worker.emit({ kind: "ready" });
    const remote = worker.filesystem();
    await remote.createAnonymous!(remote.root, 0o600);
    await remote.createAnonymous!(remote.root, 0o600);
    await vi.advanceTimersByTimeAsync(0);
    worker.emit({ kind: "result", result: { stdout: "kept\n", stderr: exitCode ? "primary failure\n" : "", exitCode } });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBeUndefined();
    expect(failedClose).toHaveBeenCalledTimes(1);
    expect(heldClose).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toEqual(exitCode
      ? { stdout: "kept\n", stderr: "primary failure\n", exitCode }
      : { stdout: "kept\n", stderr: "Filesystem cleanup failed: retained cleanup failure\n", exitCode: 1 });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([false, 0, "", null, undefined, NaN])("surfaces falsey cleanup-only failure %s without losing completed output", async reason => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const close = vi.fn(async () => { throw reason; });
    vi.spyOn(filesystem, "release").mockImplementation(close);
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    const worker = workers[0]!;
    worker.emit({ kind: "ready" });
    const remote = worker.filesystem();
    await remote.createAnonymous!(remote.root, 0o600);
    await vi.advanceTimersByTimeAsync(0);
    worker.emit({ kind: "result", result: { stdout: "completed", stderr: "warning", exitCode: 0 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(await running).toEqual({ stdout: "completed", stderr: `warning\nFilesystem cleanup failed: ${String(reason)}\n`, exitCode: 1 });
    expect(close).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["timeout", "worker error"])("preserves %s primacy and waits for retained cleanup rejection", async termination => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const close = vi.fn(async () => { await held; throw false; });
    vi.spyOn(filesystem, "release").mockImplementation(close);
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    let settled = false;
    void running.then(() => { settled = true; });
    const worker = workers[0]!;
    worker.emit({ kind: "ready" });
    const remote = worker.filesystem();
    await remote.createAnonymous!(remote.root, 0o600);
    await vi.advanceTimersByTimeAsync(0);
    if (termination === "timeout") await vi.advanceTimersByTimeAsync(5000);
    else {
      worker.dispatchEvent(Object.assign(new Event("error", { cancelable: true }), { message: "worker crashed" }));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(settled).toBe(false);
    worker.emit({ kind: "result", result: { stdout: "stale", stderr: "", exitCode: 0 } });
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(await running).toEqual(termination === "timeout"
      ? { stdout: "", stderr: "Shell worker exceeded the 5-second deadline\n", exitCode: 124 }
      : { stdout: "", stderr: "worker crashed\n", exitCode: 1 });
    expect(close).toHaveBeenCalledTimes(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not let throwing cleanup diagnostic conversion prevent settlement", async () => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const reason = { toString() { throw new Error("diagnostic conversion"); } };
    vi.spyOn(filesystem, "release").mockImplementation(async () => { throw reason; });
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    workers[0]!.emit({ kind: "ready" });
    const remote = workers[0]!.filesystem();
    await remote.createAnonymous!(remote.root, 0o600);
    await vi.advanceTimersByTimeAsync(0);
    workers[0]!.emit({ kind: "result", result: { stdout: "", stderr: "", exitCode: 0 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(await running).toEqual({ stdout: "", stderr: "Filesystem cleanup failed: Unknown cleanup failure\n", exitCode: 1 });
  });

  it("continues resource cleanup when worker termination and auxiliary close throw", async () => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const close = vi.fn(async () => {});
    vi.spyOn(filesystem, "release").mockImplementation(close);
    const auxiliaryClose = vi.fn(() => { throw new Error("auxiliary close failed"); });
    vi.spyOn(browserWorkerRuntime, "create").mockReturnValue({ worker: Object.assign(new EventTarget(), { postMessage: vi.fn() }), close: auxiliaryClose });
    const running = executeInWorker(filesystem, "controlled", "/", "help", vi.fn());
    const worker = workers[0]!;
    worker.terminate.mockImplementation(() => { throw new Error("termination failed"); });
    worker.emit({ kind: "ready" });
    worker.emit({ kind: "aux-create", identity: 1, worker: "regex", data: {} });
    const remote = worker.filesystem();
    await remote.createAnonymous!(remote.root, 0o600);
    await vi.advanceTimersByTimeAsync(0);
    worker.emit({ kind: "result", result: { stdout: "", stderr: "", exitCode: 0 } });
    await vi.advanceTimersByTimeAsync(0);
    expect(await running).toEqual({ stdout: "", stderr: "Filesystem cleanup failed: termination failed\n", exitCode: 1 });
    expect(auxiliaryClose).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not execute on the page when dedicated workers cannot start", async () => {
    vi.stubGlobal("Worker", class {
      constructor() {
        throw new Error("Workers blocked by browser policy");
      }
    });
    const session = await createSession();
    const result = await session.run("echo must-not-run > /home/unexpected.txt");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Workers blocked by browser policy");
    expect((await session.entries()).some((entry) => entry.path === "/home/unexpected.txt")).toBe(false);
  });

  it("terminates a worker that never acknowledges startup", async () => {
    const workers = controlledWorkers();
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = executeInWorker(filesystem, "echo blocked", "/", "help", vi.fn());
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toMatchObject({ exitCode: 124 });
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
  });

  it("retains acknowledged writes, ignores stale messages, and restarts after hard termination", async () => {
    const workers = controlledWorkers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const state = vi.fn();
    vi.useFakeTimers();
    const running = executeInWorker(filesystem, "blocked work", "/", "help", state);
    const worker = workers[0]!;
    worker.emit({ kind: "ready" });
    worker.emit({ kind: "state", cwd: "/saved" });
    const remote = worker.filesystem();
    const file = await remote.create!(remote.root, new TextEncoder().encode("kept"), { flag: "wx", access: "readwrite" });
    expect(await remote.write!(file.ino, file.fh, 0n, Uint8Array.of(7))).toBe(1);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await running).toMatchObject({ exitCode: 124 });
    expect(state).toHaveBeenLastCalledWith("/saved");
    expect(await readFuseFile(filesystem, "/kept")).toEqual(new Uint8Array([7]));
    worker.emit({ kind: "fs", identity: 2, method: "create", args: [remote.root, new TextEncoder().encode("late"), { flag: "wx", access: "readwrite" }] });
    worker.emit({ kind: "state", cwd: "/late" });
    await expect(statFusePath(filesystem, "/late")).rejects.toMatchObject({ code: "ENOENT" });
    expect(state).toHaveBeenCalledTimes(1);
    const next = executeInWorker(filesystem, "echo next", "/", "help", state);
    expect(workers).toHaveLength(2);
    workers[1]!.emit({ kind: "ready" });
    workers[1]!.emit({ kind: "result", result: { stdout: "next\n", stderr: "", exitCode: 0 } });
    expect(await next).toMatchObject({ stdout: "next\n", exitCode: 0 });
    expect(workers[1]!.terminate).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["error", "messageerror"])("fails closed on worker %s", async (event) => {
    const workers = controlledWorkers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const running = executeInWorker(filesystem, "echo never", "/", "help", vi.fn());
    workers[0]!.dispatchEvent(Object.assign(new Event(event, { cancelable: true }), { message: "worker crashed" }));
    expect(await running).toMatchObject({ exitCode: 1, stdout: "" });
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed completion messages instead of returning an invalid result", async () => {
    const workers = controlledWorkers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const running = executeInWorker(filesystem, "echo never", "/", "help", vi.fn());
    workers[0]!.emit({ kind: "ready" });
    workers[0]!.dispatchEvent(new MessageEvent("message", { data: { kind: "result" } }));
    expect(await running).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("Invalid worker result") });
    expect(workers[0]!.terminate).toHaveBeenCalledTimes(1);
  });

  it("owns and closes auxiliary workers when the execution deadline fires", async () => {
    const workers = controlledWorkers();
    const close = vi.fn();
    const auxiliary = Object.assign(new EventTarget(), { postMessage: vi.fn() });
    vi.spyOn(browserWorkerRuntime, "create").mockReturnValue({ worker: auxiliary, close });
    vi.useFakeTimers();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const running = executeInWorker(filesystem, "grep pattern", "/", "help", vi.fn());
    workers[0]!.emit({ kind: "ready" });
    workers[0]!.emit({ kind: "aux-create", identity: 1, worker: "regex", data: {} });
    workers[0]!.emit({ kind: "aux-message", identity: 1, value: { search: "pattern" } });
    expect(auxiliary.postMessage).toHaveBeenCalledWith({ search: "pattern" });
    auxiliary.dispatchEvent(new MessageEvent("message", { data: "matched" }));
    expect(workers[0]!.postMessage).toHaveBeenCalledWith({ kind: "aux-event", identity: 1, event: "message", value: "matched" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(await running).toMatchObject({ exitCode: 124 });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([false, true])("kills synchronous work without blocking the page and recovers with module syntax: %s", async (moduleSyntax) => {
    const fixture = browserWorkerFixture(`
      ${moduleSyntax ? "void import.meta.url;" : ""}
      globalThis.addEventListener("message", ({data}) => {
        if (data.kind !== "start") return;
        if (data.command === "block") {
          globalThis.postMessage({kind:"state",cwd:"/busy"});
          while (true) {}
        }
        globalThis.postMessage({kind:"result",result:{stdout:"recovered",stderr:"",exitCode:0}});
      });
      globalThis.postMessage({kind:"ready"});
    `);
    vi.stubGlobal("Worker", fixture.Worker);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let started!: () => void;
    const busy = new Promise<void>((resolve) => { started = resolve; });
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    try {
      const running = executeInWorker(filesystem, "block", "/", "help", started);
      await Promise.race([busy, running.then(result => { throw new Error(`Worker exited before blocking: ${result.stderr}`); })]);
      await delay(1);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await running).toMatchObject({ exitCode: 124 });
      await fixture.close();
      expect(fixture.workers.size).toBe(0);
      expect(await executeInWorker(filesystem, "next", "/", "help", vi.fn())).toMatchObject({ stdout: "recovered", exitCode: 0 });
    } finally {
      await fixture.close();
    }
  });
});
