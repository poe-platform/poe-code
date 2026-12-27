import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe, type ByteSink } from "safe-bash-contracts";
import { createUnameCommand, type UnameCommandsOptions } from "./index.js";

const routes: { name: string; args: string[]; stream: "stdout" | "stderr"; options?: UnameCommandsOptions }[] = [
  { name: "identity", args: [], stream: "stdout" },
  { name: "help", args: ["--help"], stream: "stdout" },
  { name: "version", args: ["--version"], stream: "stdout" },
  { name: "unknown option", args: ["--unknown"], stream: "stderr" },
  { name: "ambiguous option", args: ["--kernel"], stream: "stderr" },
  { name: "option argument", args: ["--all=yes"], stream: "stderr" },
  { name: "short option", args: ["-z"], stream: "stderr" },
  { name: "operand", args: ["extra"], stream: "stderr" },
  { name: "escaped operand", args: ["'\\\n\t".repeat(10_000)], stream: "stderr" },
  { name: "argument budget", args: ["-s"], stream: "stderr", options: { limits: { maxArgumentBytes: 1 } } },
];

async function execute(route: typeof routes[number], signal: AbortSignal, sink: ByteSink) {
  const unexpected: ByteSink = { write() { throw new Error("unexpected output stream"); } };
  return createUnameCommand(route.options).execute({
    command: "uname", args: route.args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
    stdout: unexpected, stderr: unexpected, [route.stream]: sink, signal,
  });
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

for (const route of routes) {
  for (const ending of ["resolve", "reject"] as const) {
    test(`uname ${route.name} preserves cancellation before a late writer ${ending}`, async () => {
      const gate = deferred();
      const entered = deferred();
      const controller = new AbortController();
      const reason = { cancelled: route.name };
      const sinkError = new Error("late sink error");
      let writes = 0;
      let settled = false;
      let failure: unknown;
      const pending = execute(route, controller.signal, {
        write() { writes++; entered.resolve(); return gate.promise; },
      }).then(() => { settled = true; }, error => { settled = true; failure = error; });
      try {
        await entered.promise;
        await setImmediate();
        assert.equal(settled, false, "output backpressure must hold the command");
        controller.abort(reason);
        await setImmediate();
        assert.equal(settled, true, "abort must settle without waiting for the sink");
        assert.equal(failure, reason);
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
      } finally {
        if (ending === "resolve") gate.resolve();
        else gate.reject(sinkError);
        await pending;
        await setImmediate();
      }
      assert.equal(failure, reason, "late sink completion must not replace the abort");
      assert.equal(writes, 1);
    });
  }
}

for (const route of [routes[0]!, routes[3]!]) {
  test(`uname ${route.name} waits for output and preserves writer errors`, async () => {
    for (const ending of ["resolve", "reject", "throw"] as const) {
      const gate = deferred();
      const controller = new AbortController();
      const error = new Error("writer failed");
      const chunks: Uint8Array[] = [];
      let settled = false;
      const pending = execute(route, controller.signal, {
        write(chunk) {
          chunks.push(chunk);
          if (ending === "throw") throw error;
          return gate.promise;
        },
      }).then(result => { settled = true; return result; }, failure => { settled = true; return failure; });
      try {
        await setImmediate();
        assert.equal(settled, ending === "throw");
        if (ending === "reject") gate.reject(error);
        else gate.resolve();
        const result = await pending;
        if (ending === "resolve") assert.deepEqual(result, { exitCode: route.stream === "stdout" ? 0 : 1 });
        else assert.equal(result, error);
        assert.equal(Buffer.concat(chunks).toString(), route.stream === "stdout"
          ? "Linux\n" : "uname: unrecognized option '--unknown'\nTry 'uname --help' for more information.\n");
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
      } finally {
        gate.resolve();
        await pending;
      }
    }
  });
}

test("uname preserves falsy cancellation reasons and aborts during write admission", async () => {
  for (const reason of [false, 0, "", null]) {
    const controller = new AbortController();
    await assert.rejects(execute(routes[0]!, controller.signal, {
      write() {
        controller.abort(reason);
        return Promise.reject(new Error("late writer failure"));
      },
    }), error => error === reason);
    await setImmediate();
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  }
});

test("uname stops chunked identity output after cancellation", async () => {
  const gate = deferred();
  const controller = new AbortController();
  const reason = { cancelled: "large identity" };
  const chunks: Uint8Array[] = [];
  const pending = execute({ ...routes[0]!, options: { kernelName: "x".repeat(40_000) } }, controller.signal, {
    write(chunk) { chunks.push(chunk); return gate.promise; },
  }).catch(error => error);
  try {
    await setImmediate();
    assert.equal(chunks.length, 1);
    assert.ok(chunks[0]!.byteLength <= 48 * 1024);
    controller.abort(reason);
  } finally {
    gate.resolve();
  }
  assert.equal(await pending, reason);
  assert.equal(chunks.length, 1);
});
