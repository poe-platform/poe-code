import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem, type FuseCreatedEntry } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile, renameFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import { Budget, type TextProgramOptions } from "safe-bash-io-engine/commands/text-programs/shared";
import { AwkRuntime } from "./awk-runtime.js";
import { AwkRetention } from "./awk-retention.js";
import { AwkParser, builtinArities } from "./awk-syntax.js";
import { createAwkCommand } from "./index.js";

function fixture(source: string, options: TextProgramOptions = {}) {
  const backing = createMemoryFuseFileSystem();
  const counts = new Map<string, number>();
  const handles = new Set<unknown>();
  let live = 0, peak = 0, stdout = "", stderr = "", charged = 0;
  const controller = new AbortController();
  const cleanups: (() => void | Promise<void>)[] = [];
  const fs: FuseFileSystem = new Proxy(backing, { get(target, key) {
    const value: unknown = Reflect.get(target, key, target);
    if (typeof value !== "function") return value;
    return async (...args: unknown[]) => {
      counts.set(String(key), (counts.get(String(key)) ?? 0) + 1);
      const result: unknown = await Reflect.apply(value, target, args);
      if (key === "open") handles.add(result);
      if (key === "create") handles.add((result as FuseCreatedEntry).fh);
      if (key === "release") handles.delete(args[1]);
      live = handles.size;
      peak = Math.max(peak, live);
      return result;
    };
  } });
  const args = createCommandArguments([source]);
  const context: CommandContext = {
    command: "awk", args: args.args, argumentValues: args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, signal: controller.signal,
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  bindFileOutputBudget(context, sink => sink, async (chunk, write) => {
    const count = await write();
    charged += count;
    return count;
  });
  const retention = new AwkRetention(options.maxRetainedBytes ?? 4096, controller.signal);
  const instance = new AwkRuntime(new AwkParser(source, builtinArities).parse(), context,
    new Budget(context, options), retention, [], []);
  return { backing, counts, context, controller, cleanups, instance, retention,
    live: () => live, peak: () => peak, stdout: () => stdout, stderr: () => stderr, charged: () => charged,
    read: async (path: string) => new TextDecoder().decode(await readFuseFile(backing, path)),
  };
}

for (const redirect of [">", ">>"]) for (const closeFirst of [false, true]) {
  test(`${redirect} preserves descriptor identity across rename (close first: ${closeFirst})`, async () => {
    const source = `BEGIN { print "before" ${redirect} "out"; fflush("out"); ${closeFirst ? 'close("out");' : ''} if (system("mv out old")) exit 5; print "after" ${redirect} "out"; print close("out") }`;
    const host = fixture(source);
    Object.assign(host.context, { invoke: async (command: string, args: readonly string[]) => {
      assert.equal(command, "sh");
      assert.deepEqual(args, ["-c", "mv out old"]);
      assert.equal(await host.read("/out"), "before\n");
      await renameFusePath(host.backing, "/out", "/old");
      return { exitCode: 0 };
    } });
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.equal(host.stdout(), "0\n");
    assert.equal(await host.read("/old"), closeFirst ? "before\n" : "before\nafter\n");
    if (closeFirst) assert.equal(await host.read("/out"), "after\n");
    else await assert.rejects(host.read("/out"), { code: "ENOENT" });
    assert.equal(host.live(), 0);
    assert.equal(host.retention.retainedBytes, 0);
  });
}

for (const redirect of [">", ">>"]) test(`${redirect} metadata work stays constant as records increase`, async () => {
  const samples = [];
  for (const records of [1, 100]) {
    const host = fixture(`BEGIN { for (i=0; i<${records}; i++) print "record" ${redirect} "out" }`);
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.equal(await host.read("/out"), "record\n".repeat(records));
    assert.equal(host.live(), 0);
    assert.equal(host.peak(), 1);
    samples.push(Object.fromEntries(["lookup", "getattr", "open", "create", "release"].map(key => [key, host.counts.get(key) ?? 0])));
  }
  assert.deepEqual(samples[1], samples[0]);
});

for (const first of [">", ">>"]) for (const second of [">", ">>"]) test(`first-open mode wins: ${first} then ${second}, close permits truncation`, async () => {
  const host = fixture(`BEGIN { print "first" ${first} "out"; print "second" ${second} "out"; print close("out"); print "new" > "out"; close("out"); print "last" >> "out" }`);
  await writeFuseFile(host.backing, "/out", new TextEncoder().encode("seed\n"));
  const write = host.backing.write!.bind(host.backing);
  const append = host.backing.append!.bind(host.backing);
  let seen = "";
  host.backing.write = async (...args) => {
    const count = await write(...args);
    if (new TextDecoder().decode(args[3]) === "second\n") seen = await host.read("/out");
    return count;
  };
  host.backing.append = async (...args) => {
    const result = await append(...args);
    if (new TextDecoder().decode(args[2]) === "second\n") seen = await host.read("/out");
    return result;
  };
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(seen, `${first === ">>" ? "seed\n" : ""}first\nsecond\n`);
  assert.equal(await host.read("/out"), "new\nlast\n");
  assert.equal(host.live(), 0);
});

for (const argument of ['"out"', '""', ""]) test(`fflush(${argument}) flushes the live descriptor without closing it`, async () => {
  const host = fixture(`BEGIN { print "first" > "out"; print fflush(${argument}); print "second" > "out" }`);
  let observed = false;
  host.context.stdout.write = async () => {
    assert.ok((host.counts.get("flush") ?? 0) >= 2);
    assert.equal(host.live(), 1);
    observed = true;
  };
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(observed, true);
  assert.equal(await host.read("/out"), "first\nsecond\n");
  assert.equal(host.counts.get("release"), 1);
});

test("eager writes remain visible to system and getline without explicit flushing", async () => {
  const host = fixture('BEGIN { print "first" > "out"; system("observe"); print (getline line < "out"), line; close("out"); print "second" > "out"; print (getline line < "out"), line }');
  Object.assign(host.context, { invoke: async () => {
    assert.equal(await host.read("/out"), "first\n");
    assert.equal(host.live(), 1);
    return { exitCode: 0 };
  } });
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(host.stdout(), "1 first\n1 first\n");
  assert.equal(await host.read("/out"), "first\nsecond\n");
  assert.equal(host.live(), 0);
});

// Recorded GNU Awk behavior: close selects the most recently opened direction,
// even when the older stream has been used again since the other was opened.
for (const writerFirst of [true, false]) for (const redirect of [">", ">>"]) {
  test(`close preserves the other direction (${redirect}, writer first: ${writerFirst})`, async () => {
    const write = `print "before" ${redirect} "out"; fflush("out");`;
    const read = 'getline observed < "out";';
    const opening = writerFirst ? write + read + `print "again" ${redirect} "out";` : read + write + read;
    const host = fixture(`BEGIN { ${opening} print close("out"); print "after" > "out"; print close("out"), close("out"), close("out") }`);
    await writeFuseFile(host.backing, "/out", new TextEncoder().encode("seed\nnext\n"));
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.equal(host.stdout(), writerFirst ? "0\n0 -1 -1\n" : "0\n0 0 -1\n");
    assert.equal(await host.read("/out"), writerFirst
      ? `${redirect === ">>" ? "seed\nnext\n" : ""}before\nagain\nafter\n` : "after\n");
    assert.equal(host.live(), 0);
    assert.equal(host.retention.retainedBytes, 0);
  });

  test(`each close releases only one direction (${redirect}, writer first: ${writerFirst})`, async () => {
    const write = `print "before" ${redirect} "out"; fflush("out");`;
    const read = 'getline observed < "out";';
    const host = fixture(`BEGIN { ${writerFirst ? write + read : read + write} print close("out"), close("out"), close("out") }`);
    await writeFuseFile(host.backing, "/out", new TextEncoder().encode("seed\n"));
    assert.equal(await host.instance.runSyncOrAsync(), 0);
    assert.equal(host.stdout(), "0 0 -1\n");
    assert.equal(await host.read("/out"), `${redirect === ">>" ? "seed\n" : ""}before\n`);
    assert.equal(host.counts.get("release"), 2);
    assert.equal(host.live(), 0);
    assert.equal(host.retention.retainedBytes, 0);
  });
}

test("closing the newer writer preserves the reader cursor", async () => {
  const host = fixture('BEGIN { getline line < "out"; print "tail" >> "out"; print close("out"); print (getline line < "out"), line; print close("out"), close("out") }');
  await writeFuseFile(host.backing, "/out", new TextEncoder().encode("first\nsecond\n"));
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(host.stdout(), "0\n1 second\n0 -1\n");
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
});

test("the open-file limit rejects a new output before opening it", async () => {
  const host = fixture('BEGIN { print "first" > "one"; print "second" > "two" }', { maxGetlineFiles: 1 });
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), /open-file limit/);
  assert.equal(host.counts.get("create"), 1);
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
});

test("closing outputs releases name and handle capacity without accumulating cleanup hooks", async () => {
  const host = fixture('BEGIN { for (i=0; i<100; i++) { name="out" i; print "x" > name; close(name) } }', { maxGetlineFiles: 1, maxRetainedBytes: 512 });
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(host.peak(), 1);
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
  assert.equal(host.cleanups.length, 0);
});

test("retained output names exhaust the text quota before acquiring another handle", async () => {
  const host = fixture('BEGIN { for (i=0; i<100; i++) print "x" > ("long-output-name-" i) }', { maxRetainedBytes: 512 });
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), /retained text limit/);
  assert.ok(host.peak() > 0 && host.peak() < 100);
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
});

for (const tail of ["", "; exit 7", "; x[1]=1; x=2"]) test(`all outputs close on completion or error: ${tail || "normal"}`, async () => {
  const host = fixture(`BEGIN { print "one" > "one"; print "two" > "two" ${tail} }`);
  if (tail === "; x[1]=1; x=2") await assert.rejects(async () => await host.instance.runSyncOrAsync(), /array/);
  else assert.equal(await host.instance.runSyncOrAsync(), tail ? 7 : 0);
  assert.equal(host.live(), 0);
  assert.equal(host.counts.get("release"), 2);
  assert.equal(host.retention.retainedBytes, 0);
});

for (const redirect of [">", ">>"]) test(`${redirect} charges actual partial writes exactly once and stops at the output budget`, async () => {
  const host = fixture(`BEGIN { print "abcdef" ${redirect} "out"; print "unreachable" }`);
  const write = host.backing.write!.bind(host.backing), append = host.backing.append!.bind(host.backing);
  host.backing.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 2), options);
  host.backing.append = (ino, fh, bytes, options) => append(ino, fh, bytes.subarray(0, 2), options);
  let accepted = 0;
  bindFileOutputBudget(host.context, sink => sink, async (chunk, write) => {
    if (accepted + chunk.length > 7) throw new Error("output budget exceeded");
    const count = await write();
    accepted += count;
    return count;
  });
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(accepted, 7);
  assert.equal(await host.read("/out"), "abcdef\n");
  assert.equal(host.live(), 0);

  const limited = fixture(`BEGIN { print "one" ${redirect} "out"; print "two" ${redirect} "out" }`);
  let remaining = 4;
  const failure = new Error("output budget exceeded");
  bindFileOutputBudget(limited.context, sink => sink, async (chunk, write) => {
    if (chunk.length > remaining) throw failure;
    const count = await write();
    remaining -= count;
    return count;
  });
  await assert.rejects(async () => await limited.instance.runSyncOrAsync(), error => error === failure);
  assert.equal(await limited.read("/out"), "one\n");
  assert.equal(limited.live(), 0);
  assert.equal(limited.retention.retainedBytes, 0);
});

for (const operation of ["create", "write", "flush"] as const) test(`${operation} failure preserves the error and retires all output handles`, async () => {
  const host = fixture('BEGIN { print "one" > "one"; print "two" > "two" }');
  const original = host.backing[operation]!.bind(host.backing);
  const failure = new FsError("EIO", { syscall: operation });
  let calls = 0;
  Object.assign(host.backing, { [operation]: async (...args: never[]) => {
    if (++calls === 2) throw failure;
    return Reflect.apply(original, host.backing, args);
  } });
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), error => operation === "create"
    ? error instanceof FsError && error.code === "EIO" && error.cause === failure : error === failure);
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
  assert.equal(host.stdout(), "");
});

for (const operation of ["flush", "release"] as const) test(`cleanup ${operation} failure still retires every output and reports failure`, async () => {
  const host = fixture('BEGIN { print "one" > "one"; print "two" > "two" }');
  const original = host.backing[operation]!.bind(host.backing);
  const failure = new FsError("EIO", { syscall: operation });
  let calls = 0;
  Object.assign(host.backing, { [operation]: async (...args: never[]) => {
    await Reflect.apply(original, host.backing, args);
    if (++calls === (operation === "flush" ? 3 : 1)) throw failure;
  } });
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), error => error === failure);
  assert.equal(host.counts.get("release"), 2);
  assert.equal(host.retention.retainedBytes, 0);
});

for (const operation of ['fflush("out")', 'fflush("")', 'fflush()', 'close("out")']) test(`${operation} reports a flush failure and keeps subsequent execution valid`, async () => {
  const host = fixture(`BEGIN { print "one" > "out"; print ${operation}, (ERRNO != ""); print "two" > "out" }`);
  const flush = host.backing.flush!.bind(host.backing);
  let calls = 0;
  host.backing.flush = async (...args) => {
    if (++calls === 2) throw new FsError("EIO", { syscall: "flush" });
    return flush(...args);
  };
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(host.stdout(), "-1 1\n");
  assert.equal(await host.read("/out"), operation.startsWith("close") ? "two\n" : "one\ntwo\n");
  assert.equal(host.live(), 0);
});

for (const phase of ["create", "write"] as const) test(`cancellation during ${phase} drains acquisition and pending writes`, async () => {
  const host = fixture('BEGIN { print "one" > "one"; print "two" > "two" }');
  const failure = new Error("cancelled output");
  const original = host.backing[phase]!.bind(host.backing);
  let entered!: () => void, resume!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const pending = new Promise<void>(resolve => { resume = resolve; });
  Object.assign(host.backing, { [phase]: async (...args: never[]) => {
    const result: unknown = await Reflect.apply(original, host.backing, args);
    entered();
    await pending;
    return result;
  } });
  const execution = host.instance.runSyncOrAsync();
  await started;
  host.controller.abort(failure);
  resume();
  await assert.rejects(async () => await execution, error => error === failure);
  assert.equal(host.counts.get("create"), 1);
  assert.equal(host.counts.get("release"), 1);
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
});

test("a zero-byte write fails instead of spinning and closes its descriptor", async () => {
  const host = fixture('BEGIN { print "one" > "out" }');
  host.backing.write = async () => 0;
  await assert.rejects(async () => await host.instance.runSyncOrAsync(), { code: "EIO" });
  assert.equal(host.counts.get("write"), 1);
  assert.equal(host.live(), 0);
});

test("standalone command retains outputs and converts write failures to a failing status", async () => {
  const host = fixture('BEGIN { print "one" > "out"; print "two" > "out" }');
  assert.deepEqual(await createAwkCommand().execute(host.context), { exitCode: 0 });
  assert.equal(await host.read("/out"), "one\ntwo\n");
  assert.equal(host.charged(), 8);
  assert.equal(host.live(), 0);
  const failed = fixture('BEGIN { print "one" > "out"; print "unreachable" }');
  failed.backing.write = async () => { throw new FsError("EIO", { syscall: "write" }); };
  assert.deepEqual(await createAwkCommand().execute(failed.context), { exitCode: 1 });
  assert.match(failed.stderr(), /awk: .*EIO/);
  assert.equal(failed.stdout(), "");
  assert.equal(failed.live(), 0);
});

for (const redirect of [">", ">>"]) test(`${redirect} preserves its write position when another writer appends`, async () => {
  const host = fixture(`BEGIN { print "one" ${redirect} "out"; system("append"); print "two" ${redirect} "out" }`);
  Object.assign(host.context, { invoke: async () => {
    await writeFuseFile(host.backing, "/out", new TextEncoder().encode("EXT\n"), { flag: "a" });
    return { exitCode: 0 };
  } });
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(await host.read("/out"), redirect === ">" ? "one\ntwo\n" : "one\nEXT\ntwo\n");
  assert.equal(host.live(), 0);
});

test("flush-all continues after an output failure and close reports release failure once", async () => {
  const host = fixture('BEGIN { print "one" > "one"; print "two" > "two"; print fflush(""); print close("one"), close("one"); print "again" > "one" }');
  const flush = host.backing.flush!.bind(host.backing), release = host.backing.release.bind(host.backing);
  let flushes = 0, releases = 0;
  host.backing.flush = async (...args) => {
    if (++flushes === 3) throw new FsError("EIO", { syscall: "flush" });
    return flush(...args);
  };
  host.backing.release = async (...args) => {
    await release(...args);
    if (++releases === 1) {
      assert.equal(flushes, 5);
      throw new FsError("EIO", { syscall: "release" });
    }
  };
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(host.stdout(), "-1\n-1 -1\n");
  assert.equal(releases, 3);
  assert.equal(await host.read("/one"), "again\n");
  assert.equal(host.retention.retainedBytes, 0);
});

test("empty printf still opens and truncates, and missing close/flush retain failure statuses", async () => {
  const host = fixture('BEGIN { printf "" > "out"; print fflush("out"), close("out"), close("out"), fflush("out") }');
  await writeFuseFile(host.backing, "/out", new TextEncoder().encode("previous"));
  assert.equal(await host.instance.runSyncOrAsync(), 0);
  assert.equal(await host.read("/out"), "");
  assert.equal(host.stdout(), "0 0 -1 -1\n");
  assert.equal(host.charged(), 0);
  assert.equal(host.live(), 0);
});

for (const flow of ["", "; next", "; nextfile", "; exit 7"]) test(`record-phase outputs stay open through END and close after ${flow || "EOF"}`, async () => {
  const host = fixture(`{ print $0 > "out" ${flow} } END { print "end" > "out" }`);
  Object.assign(host.context, { stdin: toByteSource("one\ntwo\n") });
  assert.equal(await host.instance.runSyncOrAsync(), flow.includes("exit") ? 7 : 0);
  assert.equal(await host.read("/out"), flow.includes("exit") || flow.includes("nextfile") ? "one\nend\n" : "one\ntwo\nend\n");
  assert.equal(host.counts.get("create"), 1);
  assert.equal(host.counts.get("release"), 1);
  assert.equal(host.live(), 0);
  assert.equal(host.retention.retainedBytes, 0);
});
