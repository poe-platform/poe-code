import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell, agentCommands, createAgentCommands, createMemoryFuseFileSystem } from "../../src/node.js";
import { workerCommands, collisionCommands, omittedOptionsCommands, cancelledOpenCommands, nativeFilesystemCommands } from "./timeout-worker-fixture.js";
import { captureContext } from "./timeout-author-20260828/fixtures.js";
import { createTimeoutCommand } from "../../src/commands/timeout/index.js";

test("hosts without an escalation boundary refuse kill-after before invoking the child", async () => {
  let invoked = false;
  const capture = captureContext(["-k0.02", "1", "child"], { invoke: async () => { invoked = true; return { exitCode: 0 }; } });
  assert.equal((await createTimeoutCommand().execute(capture.context)).exitCode, 125);
  assert.equal(invoked, false);
  assert.equal(capture.stderr(), "timeout: hard escalation is unavailable on this host\n");
});

test("cancelled worker open replies release their admitted handle before continuing", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("retained"));
  const shell = new Shell({ fs: fs, deviceView: "provided", workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "cancelledOpenCommands",
  }] }).use(agentCommands()).use(cancelledOpenCommands());
  try {
    const result = await shell.exec("timeout -k0.02 2 cancelled-open-child");
    assert.equal(result.exitCode, 9);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), { closes: 1 });
    assert.equal((await shell.exec("printf reusable")).stdout, "reusable");
  } finally { await shell.dispose(); }
});

test("agent composition retains an explicitly supplied kill-after policy", async () => {
  const timeout = createAgentCommands({ timeout: { killAfterPolicy: async () => ({ exitCode: 137 }) } }).find(command => command.name === "timeout")!;
  const capture = captureContext(["-k0.02", "1", "child"], { invoke: async () => assert.fail("explicit policy was discarded") });
  assert.equal((await timeout.execute(capture.context)).exitCode, 137);
});

test("default kill-after terminates a shell which ignores TERM", { timeout: 15000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("timeout -k0.02 0.2 sh -c 'trap \"\" TERM; while :; do :; done'");
    assert.equal(result.exitCode, 137);
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("explicit worker commands can be forcibly retired while their event loop is blocked", { timeout: 15000 }, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "workerCommands",
  }] });
  shell.use(agentCommands()).use(workerCommands());
  try {
    const result = await shell.exec("timeout -k0.02 0.2 sh -c 'trap \"\" TERM; busy-child'");
    assert.equal(result.exitCode, 137);
    assert.equal(result.stdout, "started");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("default TERM can retire a blocked event loop without waiting for escalation", { timeout: 15000 }, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "workerCommands",
  }] });
  shell.use(agentCommands()).use(workerCommands());
  try {
    const result = await shell.exec("timeout --preserve-status -k1 0.1 busy-child");
    assert.equal(result.exitCode, 143);
    assert.equal(result.stdout, "started");
  } finally { await shell.dispose(); }
});

test("default signal disposition and preserve-status agree after worker retirement", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("timeout --preserve-status -k0.02 0.02 sleep 1");
    assert.equal(result.exitCode, 143);
    assert.equal(result.stderr, "");
    const bytes = await shell.exec('v=$(printf "\\377"); timeout -k0.02 2 printf %s "$v"');
    assert.equal(bytes.exitCode, 0);
    assert.deepEqual(bytes.stdoutBytes, Uint8Array.of(255));
  } finally { await shell.dispose(); }
});

test("worker timeout preserves child status without expiry", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("timeout -k0.03 2 sh -c 'printf done; exit 9'");
    assert.equal(result.exitCode, 9);
    assert.equal(result.stdout, "done");
  } finally { await shell.dispose(); }
});

test("worker children inherit the caller's creation mask", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("umask 000; timeout -k0.02 2 sh -c 'printf data > /created'");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/created")).mode! & 0o777, 0o666);
  } finally { await shell.dispose(); }
});

test("worker children inherit ignored TERM from their caller", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("trap '' TERM; timeout -k0.02 0.2 sh -c 'while :; do :; done'");
    assert.equal(result.exitCode, 137);
  } finally { await shell.dispose(); }
});

test("parent cancellation retires the worker and preserves the parent's reason", { timeout: 15000 }, async () => {
  const controller = new AbortController();
  const reason = new Error("caller cancelled");
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(agentCommands());
  try {
    await assert.rejects(shell.exec("timeout -k0.02 2 sh -c 'printf ready; while :; do :; done'", {
      signal: controller.signal,
      stdout: { async write() { controller.abort(reason); } },
    }), error => error === reason);
  } finally { await shell.dispose(); }
});

test("worker timeout retires a pending stdin read and leaves closure to its caller", { timeout: 15000 }, async () => {
  let started = false;
  let closes = 0;
  const stdin = {
    [Symbol.asyncIterator]() {
      return {
        next() { started = true; return new Promise<IteratorResult<Uint8Array>>(() => {}); },
        async return() { closes++; return { done: true as const, value: undefined }; },
      };
    },
  };
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("timeout -k0.02 0.2 cat", { stdin });
    assert.equal(result.exitCode, 124);
    assert.equal(started, true);
    assert.equal(closes, 1);
  } finally { await shell.dispose(); }
});

test("STOP waits for hard escalation rather than terminating the child", { timeout: 15000 }, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.use(agentCommands());
  try {
    const result = await shell.exec("timeout --preserve-status -s STOP -k0.02 0.02 sleep 1");
    assert.equal(result.exitCode, 137);
  } finally { await shell.dispose(); }
});

test("worker dispatch preserves custom commands colliding with internal entry names", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "collisionCommands",
  }] }).use(agentCommands()).use(collisionCommands());
  try {
    for (const command of ["__timeout_worker_entry", "__timeout_worker_entry-"]) {
      const result = await shell.exec(`timeout -k0.02 2 ${command}`);
      assert.equal(result.exitCode, 9);
      assert.equal(result.stdout, command);
      assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});

test("worker filesystem calls retain their signal when options are explicitly undefined", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("retained"));
  const core = fs;
  const read = core.read.bind(core);
  let observedSignal: AbortSignal | undefined;
  core.read = async (ino, handle, offset, length, options) => {
    observedSignal = options?.signal;
    assert.ok(observedSignal instanceof AbortSignal);
    assert.equal(observedSignal.aborted, false);
    return read(ino, handle, offset, length, options);
  };
  const shell = new Shell({ fs: fs, deviceView: "provided", workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "omittedOptionsCommands",
  }] }).use(agentCommands()).use(omittedOptionsCommands());
  try {
    const result = await shell.exec("timeout -k0.02 2 omitted-options-child");
    assert.equal(result.exitCode, 9);
    assert.equal(result.stdout, "retained");
    assert.equal(result.stderr, "");
    assert.ok(observedSignal instanceof AbortSignal);
  } finally { await shell.dispose(); }
});

test("worker filesystem calls preserve optional positional arguments before options", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("retained"));
  const core = fs;
  const getattr = core.getattr.bind(core);
  const setattr = core.setattr!.bind(core);
  const calls: { argument: unknown; signal: AbortSignal | undefined }[] = [];
  core.getattr = async (ino, handle, options) => {
    assert.ok(options?.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    calls.push({ argument: handle, signal: options?.signal });
    return getattr(ino, handle, options);
  };
  core.setattr = async (ino, attributes, handle, options) => {
    assert.ok(options?.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    calls.push({ argument: handle, signal: options?.signal });
    return setattr(ino, attributes, handle, options);
  };
  const shell = new Shell({ fs: fs, deviceView: "provided", workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "omittedOptionsCommands",
  }] }).use(agentCommands()).use(omittedOptionsCommands());
  try {
    const result = await shell.exec("timeout -k0.02 2 optional-position-child");
    assert.equal(result.exitCode, 9);
    assert.equal(result.stderr, "");
    assert.ok(calls.length >= 6);
    assert.deepEqual(calls.map(call => call.argument), Array(calls.length).fill(undefined));
    for (const call of calls) {
      assert.ok(call.signal instanceof AbortSignal);
    }
    core.getattr = getattr;
    core.setattr = setattr;
    assert.equal((await readFuseFile(fs, "/file")).length, 0);
  } finally { await shell.dispose(); }
});

for (const operation of ["metadata", "stream"] as const) {
  test(`ordinary nested timeout cancels worker ${operation} operations`, async () => {
    for (const isolated of [false, true]) {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/blocked", new Uint8Array());
      let started = false, closed = false;
      const wait = async (signal: AbortSignal | undefined) => {
        assert.ok(signal instanceof AbortSignal);
        signal.throwIfAborted();
        started = true;
        try {
          await new Promise<never>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        } finally { closed = true; }
      };
      const core = fs;
      if (operation === "metadata") {
        const original = core.lookup.bind(core);
        core.lookup = async (parent, name, options) => {
          if (new TextDecoder().decode(name) === "blocked") await wait(options?.signal);
          return original(parent, name, options);
        };
      } else {
        const original = core.read.bind(core);
        core.read = async (ino, handle, offset, length, options) => {
          await wait(options?.signal);
          return original(ino, handle, offset, length, options);
        };
      }
      const shell = new Shell({ fs: fs, deviceView: "provided" }).use(agentCommands());
      try {
        const child = operation === "metadata" ? "ls -d /blocked" : "cat /blocked";
        const script = `sh -c 'timeout 0.2 ${child}; printf continued; sleep 0.1'`;
        const observations: boolean[] = [];
        const result = await shell.exec(isolated ? `timeout --preserve-status -k0.1 5 ${script}` : script, {
          stdout: { async write(bytes) {
            if (new TextDecoder().decode(bytes) === "continued") observations.push(closed);
          } },
        });
        assert.equal(result.exitCode, 0);
        assert.deepEqual(observations, [true]);
        assert.equal(started, true);
        assert.equal(closed, true);
        assert.equal((await shell.exec("printf reusable")).stdout, "reusable");
      } finally { await shell.dispose(); }
    }
  });
}

for (const grace of ["", "-k0", "-k inf"]) {
  test(`timeout ${grace} preserves ignored signals without escalation`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
    try {
      for (const [signal, child] of [
        ["-s CONT", "sleep 0.3"],
        ["", "bash -c 'trap \"\" TERM; sleep 0.3'"],
      ]) {
        const result = await shell.exec(`timeout --preserve-status ${signal} ${grace} 0.2 ${child}`);
        assert.equal(result.exitCode, 0, result.stderr);
      }
    } finally { await shell.dispose(); }
  });
}

test("timeout without kill-after terminates CPU-bound children with KILL", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    const result = await shell.exec("timeout -s KILL 0.04 bash -c 'while :; do :; done'");
    assert.equal(result.exitCode, 137);
  } finally { await shell.dispose(); }
});

test("stop signals without finite escalation fail before starting a worker", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    for (const signal of ["STOP", "TSTP", "TTIN", "TTOU"]) {
      for (const grace of ["", "-k0", "-k inf", "-k infinity"]) {
        const controller = new AbortController();
        const guard = setTimeout(() => controller.abort(new Error("stranded stopped worker")), 1000);
        try {
          const result = await shell.exec(`timeout -s ${signal} ${grace} 0.02 sleep 0.05`, { signal: controller.signal });
          assert.equal(result.exitCode, 125);
          assert.match(result.stderr, /stop signals require finite kill-after/);
        } finally { clearTimeout(guard); }
      }
    }
  } finally { await shell.dispose(); }
});

test("exported functions survive the timeout worker boundary", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    for (const grace of ["", "-k1"]) {
      const result = await shell.exec(`myfn() { printf 'from_fn:%s' "$1"; }; export -f myfn; timeout ${grace} 5 bash -c 'myfn value'`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "from_fn:value");
    }
  } finally { await shell.dispose(); }
});


test("exported functions cannot shadow the worker transport entry", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(agentCommands());
  try {
    const result = await shell.exec("__timeout_worker_entry() { echo intercepted; }; export -f __timeout_worker_entry; timeout 5 echo expected");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "expected\n");
  } finally { await shell.dispose(); }
});


test("worker transport retains append commits after reply cancellation and streams publication", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/file", new TextEncoder().encode("old"));
  const shell = new Shell({ fs: memory, deviceView: "provided", workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "nativeFilesystemCommands",
  }] }).use(agentCommands()).use(nativeFilesystemCommands());
  try {
    const append = await shell.exec("timeout -k0.02 2 late-append-child");
    assert.equal(append.exitCode, 0, append.stderr);
    assert.equal(append.stdout, "4:7:true");
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/file")), "old new");
    const publication = await shell.exec("timeout -k0.02 2 publication-child");
    assert.equal(publication.exitCode, 0, publication.stderr);
    assert.equal(publication.stdout, "3:1:11");
    assert.equal(new TextDecoder().decode(await readFuseFile(memory, "/published")), "onetwothree");
  } finally { await shell.dispose(); }
});

test("worker publication closes a failing source iterator exactly once", async () => {
  const memory = createMemoryFuseFileSystem();
  memory.publish = async (_parent, _name, bytes) => {
    const iterator = bytes[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.();
    throw new Error("Expected source cleanup failure");
  };
  const shell = new Shell({ fs: memory, deviceView: "provided", workerModules: [{
    specifier: new URL("./timeout-worker-fixture.ts", import.meta.url).href,
    exportName: "nativeFilesystemCommands",
  }] }).use(agentCommands()).use(nativeFilesystemCommands());
  try {
    const result = await shell.exec("timeout 5 publication-close-child");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1");
  } finally { await shell.dispose(); }
});
