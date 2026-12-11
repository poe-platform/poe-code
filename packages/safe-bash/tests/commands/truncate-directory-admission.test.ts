import { mkdirFusePath, readFuseFile, removeFusePath, resolveFusePath, statFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { truncateCommand } from "../../src/commands/truncate.js";
import { FsError, type CommandContext, type InvocationCleanup } from "../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const maximum = (1n << 63n) - 1n;

function deferred() {
  let resolve!: () => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function fixture(offset = 0n) {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/work/reference", { recursive: true });
  await writeFuseFile(memory, "/work/target", encode("abcdef"), { mode: 0o640 });
  const backing = memory;
  const reference = await resolveFusePath(backing, "/work/reference");
  const callbacks: InvocationCleanup[] = [];
  const events: string[] = [];
  const admissions: { access: string | undefined; signal: AbortSignal | undefined }[] = [];
  const fs: FuseFileSystem = {
    ...backing,
    async getattr(ino, fh, options) {
      if (ino === reference.ino) events.push("reference-stat");
      return backing.getattr(ino, fh, options);
    },
    async open(ino, options) {
      assert.ok(callbacks.length, "cleanup must be registered before acquisition");
      if (ino === reference.ino) {
        events.push("reference-open");
        admissions.push({ access: options?.access, signal: options?.signal });
      } else events.push("target-open");
      return backing.open(ino, options);
    },
    async seekEnd(ino, _fh, options) {
      assert.equal(this, fs);
      assert.equal(ino, reference.ino);
      options?.signal?.throwIfAborted();
      events.push("reference-seek");
      return offset;
    },
    async setattr(ino, attributes, fh, options) {
      events.push(`truncate:${attributes.size}`);
      return backing.setattr!(ino, attributes, fh, options);
    },
    async release(ino, fh) {
      assert.equal(this, fs);
      events.push(ino === reference.ino ? "reference-close" : "target-close");
      await backing.release(ino, fh);
    },
  };
  return { memory, fs, backing, reference, callbacks, events, admissions };
}

async function execute(
  setup: Awaited<ReturnType<typeof fixture>>,
  args: readonly string[] = ["-r", "reference", "target"],
  signal = new AbortController().signal
) {
  const stdout: number[] = [],
    stderr: number[] = [];
  const context: CommandContext = {
    command: "truncate",
    args,
    cwd: "/work",
    env: { LC_ALL: "C" },
    fs: setup.fs,
    signal,
    stdin: {
      [Symbol.asyncIterator]() {
        assert.fail("truncate must not acquire stdin");
      }
    },
    stdout: {
      async write(bytes) {
        stdout.push(...bytes);
      }
    },
    stderr: {
      async write(bytes) {
        stderr.push(...bytes);
      }
    },
    registerCleanup(cleanup) {
      setup.events.push("registered");
      setup.callbacks.push(cleanup);
    }
  };
  const result = await truncateCommand().execute(context);
  return {
    exitCode: result.exitCode,
    stdout: Uint8Array.from(stdout),
    stderr: Uint8Array.from(stderr),
    target: await readFuseFile(setup.memory, "/work/target")
  };
}

test("truncate admits native readonly directory references before targets", async () => {
  const setup = await fixture();
  assert.deepEqual(await execute(setup), {
    exitCode: 0, stdout: encode(""), stderr: encode(""), target: encode("")
  });
  assert.deepEqual(setup.admissions.map(({ access }) => access), ["read"]);
  assert.ok(setup.admissions.every(({ signal }) => signal instanceof AbortSignal));
  assert.deepEqual(setup.events.filter(event => event !== "registered" && event !== "reference-stat"), [
    "reference-open", "reference-seek", "reference-close", "target-open", "truncate:0", "target-close"
  ]);
  await Promise.all(setup.callbacks.map(cleanup => cleanup()));
  assert.equal(setup.events.filter(event => event === "reference-close").length, 1);
  assert.equal((await statFusePath(setup.memory, "/work/target")).mode! & 0o777, 0o640);
});

for (const entry of [
  { offset: 0n, size: "+2", expected: "ab" },
  { offset: 0n, size: "-1", expected: "" },
  { offset: 0n, size: "%2", expected: "" },
  { offset: maximum, size: "-9223372036854775806", expected: "a" },
  { offset: maximum, size: "-9223372036854775807", expected: "" },
  { offset: maximum, size: "<3", expected: "abc" },
  {
    offset: maximum,
    size: "+1",
    expected: "abcdef",
    diagnostic: "overflow extending size of file 'target'"
  },
  {
    offset: maximum,
    size: "%2",
    expected: "abcdef",
    diagnostic: "overflow rounding up size of file 'target'"
  }
])
  test(`truncate source-derived directory reference offset ${entry.offset}, size ${entry.size}`, async () => {
    const setup = await fixture(entry.offset);
    assert.deepEqual(await execute(setup, ["-r", "reference", `-s${entry.size}`, "target"]), {
      exitCode: entry.diagnostic ? 1 : 0,
      stdout: encode(""),
      stderr: encode(entry.diagnostic ? `truncate: ${entry.diagnostic}\n` : ""),
      target: encode(entry.expected)
    });
    assert.equal(setup.events.filter((event) => event === "reference-seek").length, 1);
    assert.equal(setup.events.filter((event) => event === "reference-close").length, 1);
    assert.equal(setup.events.filter((event) => event === "target-close").length, 1);
  });

test("truncate snapshots one directory reference before ordered repeated targets", async () => {
  const setup = await fixture(maximum);
  const result = await execute(setup, [
    "-r",
    "reference",
    "-s-9223372036854775805",
    "target",
    "target"
  ]);
  assert.deepEqual(result, {
    exitCode: 0,
    stdout: encode(""),
    stderr: encode(""),
    target: encode("ab")
  });
  assert.deepEqual(setup.events.filter(event => event !== "registered" && event !== "reference-stat"), [
    "reference-open", "reference-seek", "reference-close",
    "target-open", "truncate:2", "target-close",
    "target-open", "truncate:2", "target-close"
  ]);
});

test("truncate uses Memory ext4 directory end rather than its stat size", async () => {
  const setup = await fixture();
  setup.fs.seekEnd = setup.backing.seekEnd!;
  assert.deepEqual(await execute(setup), {
    exitCode: 1,
    stdout: encode(""),
    stderr: encode("truncate: failed to truncate 'target' at 9223372036854775807 bytes: File too large\n"),
    target: encode("abcdef")
  });
  assert.ok(setup.events.includes("target-open"));
  assert.ok(setup.events.includes("target-close"));
  assert.deepEqual(setup.events.filter(event => event.startsWith("truncate:")), [`truncate:${maximum}`]);
});

test("truncate regular reference never requests retained directory admission", async () => {
  const setup = await fixture();
  await removeFusePath(setup.memory, "/work/reference", { recursive: true });
  await writeFuseFile(setup.memory, "/work/reference", encode("123"));
  Object.defineProperty(setup.fs, "seekEnd", {
    get() {
      assert.fail("regular reference read lookup");
    }
  });
  assert.deepEqual(await execute(setup), {
    exitCode: 0,
    stdout: encode(""),
    stderr: encode(""),
    target: encode("abc")
  });
  assert.deepEqual(setup.admissions, []);
});

for (const method of ["open", "seekEnd"] as const)
  test(`truncate captures directory ${method} callable once per operation`, async () => {
    const setup = await fixture();
    let lookups = 0,
      calls = 0;
    const owner = setup.fs;
    const original = setup.fs[method]!;
    Object.defineProperty(owner, method, {
      get() {
        lookups++;
        return function (this: unknown, ...args: unknown[]) {
          assert.equal(this, owner);
          calls++;
          return Reflect.apply(original, this, args);
        };
      }
    });
    assert.equal((await execute(setup)).exitCode, 0);
    assert.equal(calls, method === "open" ? 2 : 1);
    assert.equal(lookups, calls);
  });

for (const reason of [false, null, 0, "", NaN])
  for (const method of ["open", "seekEnd"] as const)
    test(`truncate directory ${method} getter abort ${String(reason)} does not dispatch`, async () => {
      const setup = await fixture();
      const controller = new AbortController();
      let calls = 0;
      const owner = setup.fs;
      Object.defineProperty(owner, method, {
        get() {
          controller.abort(reason);
          return () => {
            calls++;
            throw new Error("returned callable must not dispatch");
          };
        }
      });
      await assert.rejects(execute(setup, undefined, controller.signal), (error) =>
        Object.is(error, reason)
      );
      const retired = await Promise.allSettled(setup.callbacks.map(cleanup => cleanup()));
      for (const result of retired) if (result.status === "rejected") assert.ok(Object.is(result.reason, reason));
      assert.equal(calls, 0);
      assert.ok(!setup.events.includes("target-open"));
      assert.equal(
        setup.events.filter((event) => event === "reference-close").length,
        method === "seekEnd" ? 1 : 0
      );
      assert.deepEqual(await readFuseFile(setup.memory, "/work/target"), encode("abcdef"));
    });

for (const reason of [false, null, 0, ""])
  for (const phase of ["lookup", "getattr"] as const)
    test(`truncate drains admitted directory ${phase} before cancellation ${String(reason)}`, async () => {
      const setup = await fixture();
      const entered = deferred(), gate = deferred();
      const controller = new AbortController();
      const original = setup.fs[phase];
      Object.defineProperty(setup.fs, phase, { value: async (...args: unknown[]) => {
        entered.resolve();
        await gate.promise;
        return Reflect.apply(original, setup.fs, args);
      } });
      let settled = false, drained = false;
      const execution = execute(setup, undefined, controller.signal).then(
        value => { settled = true; return { value }; },
        error => { settled = true; return { error }; }
      );
      await Promise.race([entered.promise, execution.then(() => assert.fail(`${phase} was not entered`))]);
      controller.abort(reason);
      const retirement = Promise.allSettled(setup.callbacks.map(cleanup => cleanup())).then(results => { drained = true; return results; });
      await turn();
      assert.equal(settled, false);
      assert.equal(drained, false);
      gate.reject(new Error("late native metadata failure"));
      assert.deepEqual(await execution, { error: reason });
      for (const result of await retirement) if (result.status === "rejected") assert.ok(Object.is(result.reason, reason));
      assert.equal(setup.events.includes("reference-open"), phase === "getattr");
      assert.equal(setup.events.filter(event => event === "reference-close").length, phase === "getattr" ? 1 : 0);
      assert.ok(!setup.events.includes("target-open"));
    });

for (const reason of [false, null, 0, ""])
  for (const phase of ["open", "seek", "close"] as const)
    test(`truncate directory drains admitted ${phase} through cancellation ${String(reason)}`, async () => {
      const setup = await fixture();
      const entered = deferred(),
        gate = deferred();
      const controller = new AbortController();
      if (phase === "open") {
        const open = setup.fs.open;
        setup.fs.open = async function (ino, options) {
          const handle = await Reflect.apply(open, this, [ino, options]);
          entered.resolve();
          await gate.promise;
          return handle;
        };
      } else if (phase === "seek") {
        setup.fs.seekEnd = async function () {
          assert.equal(this, setup.fs);
          entered.resolve();
          await gate.promise;
          return 0n;
        };
      } else {
        const close = setup.fs.release;
        setup.fs.release = async function (ino, fh) {
          entered.resolve();
          await gate.promise;
          await Reflect.apply(close, this, [ino, fh]);
        };
      }
      let settled = false,
        drained = false;
      const execution = execute(setup, undefined, controller.signal).then(
        (value) => {
          settled = true;
          return { value };
        },
        (error) => {
          settled = true;
          return { error };
        }
      );
      await Promise.race([
        entered.promise,
        execution.then(() => assert.fail(`directory ${phase} was not entered`))
      ]);
      controller.abort(reason);
      const retirement = Promise.allSettled([...setup.callbacks, ...setup.callbacks].map(cleanup => cleanup())).then(results => {
        for (const result of results) if (result.status === "rejected") assert.ok(Object.is(result.reason, reason));
        drained = true;
      });
      await turn();
      assert.equal(settled, false);
      assert.equal(drained, false);
      assert.equal(setup.events.filter((event) => event === "reference-close").length, 0);
      gate.resolve();
      assert.deepEqual(await execution, { error: reason });
      await retirement;
      assert.equal(setup.events.filter((event) => event === "reference-close").length, 1);
      assert.ok(!setup.events.includes("target-open"));
      assert.deepEqual(await readFuseFile(setup.memory, "/work/target"), encode("abcdef"));
    });

for (const failure of [false, null, 0, "", new Error("ignored reference close")])
  test(`truncate ignores directory reference close failure ${String(failure)} once before target dispatch`, async () => {
    const setup = await fixture();
    const close = setup.fs.release;
    setup.fs.release = async function (ino, fh) {
      await Reflect.apply(close, this, [ino, fh]);
      if (ino === setup.reference.ino) throw failure;
    };
    assert.deepEqual(await execute(setup), {
      exitCode: 0,
      stdout: encode(""),
      stderr: encode(""),
      target: encode("")
    });
    await Promise.all(setup.callbacks.map((cleanup) => cleanup()));
    assert.equal(setup.events.filter((event) => event === "reference-close").length, 1);
    assert.ok(setup.events.indexOf("reference-close") < setup.events.indexOf("target-open"));
  });

test("truncate preserves directory ESPIPE over ignored close and never attempts targets", async () => {
  const setup = await fixture();
  setup.fs.seekEnd = async () => {
    throw new FsError("ESPIPE");
  };
  const close = setup.fs.release;
  setup.fs.release = async function (ino, fh) {
    await Reflect.apply(close, this, [ino, fh]);
    throw new FsError("EIO");
  };
  assert.deepEqual(await execute(setup, ["-r", "reference", "target", "new"]), {
    exitCode: 1,
    stdout: encode(""),
    stderr: encode("truncate: cannot get the size of 'reference': Illegal seek\n"),
    target: encode("abcdef")
  });
  await Promise.all(setup.callbacks.map((cleanup) => cleanup()));
  assert.ok(!setup.events.includes("target-open"));
  await assert.rejects(
    statFusePath(setup.memory, "/work/new"),
    (error) => error instanceof FsError && error.code === "ENOENT"
  );
});
