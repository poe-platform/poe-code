import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, renameFusePath, writeFuseFile } from "safe-bash-contracts";
import { CommandRegistry, DurableExecution, type FileBinding } from "./index.js";
import type { Snapshot } from "./machine.js";

test("file redirections restore every boundary without truncating or invoking twice", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { calls.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0] + "\n")); return { exitCode: 0 }; } },
    { name: "copy", execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'emit first > /out; emit second >> /out; copy < /out';
  await writeFuseFile(fs, "/out", new TextEncoder().encode("old"));
  let execution = new DurableExecution(source, { commands, fs, files });
  const events: string[] = [];
  try {
    for (let count = 0; count < 100; count++) {
      const event = await execution.step();
      events.push(event.kind);
      if (event.kind === "before-redirection" && calls.length === 0) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "old");
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["first", "second"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "first\nsecond\n");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "first\nsecond\n");
    assert.equal(files.size, 0);
    assert.equal(events.filter(event => event === "before-close").length, 3);
  } finally { await fs.destroy(); }
});

test("a restored group keeps its open inode across rename and path replacement", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0] + "\n")); return { exitCode: 0 }; } },
    { name: "rename", execute: async () => {
      await renameFusePath(fs, "/out", "/moved");
      await writeFuseFile(fs, "/out", new TextEncoder().encode("replacement"));
      return { exitCode: 0 };
    } },
  ]);
  const source = '{ emit a; rename; emit b; } > /out';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 70; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/moved")), "a\nb\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "replacement");
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("descriptor duplication preserves ordering and shared file offsets", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "both", execute: async context => {
    await context.stdout.write(new TextEncoder().encode("out"));
    await context.stderr.write(new TextEncoder().encode("err"));
    return { exitCode: 0 };
  } }]);
  try {
    for (const [redirects, file, stdout] of [["> /out 2>&1", "outerr", ""], ["2>&1 > /out", "out", "err"], ["3> /out 1>&3 2>&1", "outerr", ""]]) {
      const files = new Map<string, FileBinding>();
      const source = `both ${redirects}`;
      let execution = new DurableExecution(source, { commands, fs, files });
      for (let count = 0; count < 70; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), file);
      assert.equal(new TextDecoder().decode(execution.result.stdout), stdout);
      assert.equal(execution.result.stderr.length, 0);
      assert.equal(files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("return restores redirection scopes and closes retained handles", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const commands = new CommandRegistry([{ name: "emit", execute: async context => {
    await context.stdout.write(new TextEncoder().encode(context.args[0] + "\n")); return { exitCode: 0 };
  } }]);
  const source = 'f() { { emit outer; { emit inner; } > /inner; return 7; } > /outer; }; f; emit "$?"';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 140; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/outer")), "outer\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/inner")), "inner\n");
    assert.equal(new TextDecoder().decode(execution.result.stdout), "7\n");
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("restore requires matching retained bindings and transfers their ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: async context => {
    calls++; await context.stdout.write(new Uint8Array([65])); return { exitCode: 0 };
  } }]);
  const source = 'effect > /out';
  const execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 10; count++) if ((await execution.step()).kind === "after-redirection") break;
    assert.equal(files.size, 1);
    const checkpoint = execution.snapshot();
    assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs }), /binding/i);
    const restored = DurableExecution.restore(source, checkpoint, { commands, fs, files });
    await assert.rejects(execution.step(), /transferred/i);
    assert.equal(files.size, 1);
    assert.equal(calls, 0);
    await restored.run();
    assert.equal(calls, 1);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("a failed redirection skips the command while retaining earlier file effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'effect > /out < /missing';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 60; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.equal(execution.result.exitCode, 1);
    assert.equal((await readFuseFile(fs, "/out")).length, 0);
    assert.equal(calls, 0);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("concurrent writes through duplicated descriptors share one serialized cursor", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: "both", execute: async context => {
    await Promise.all([context.stdout.write(new TextEncoder().encode("one")), context.stderr.write(new TextEncoder().encode("two"))]);
    return { exitCode: 0 };
  } }]);
  try {
    await new DurableExecution('both > /out 2>&1', { commands, fs }).run();
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "onetwo");
  } finally { await fs.destroy(); }
});

test("pause retains admitted writes until resumed without releasing their file", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const write = fs.write!.bind(fs);
  fs.write = async (...args) => { started.resolve(); await finish.promise; return write(...args); };
  let output!: Promise<void>;
  const commands = new CommandRegistry([{ name: "emit", execute: context => {
    output = Promise.resolve(context.stdout.write(new TextEncoder().encode("kept")));
    return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('emit > /out', { commands, fs, files });
  try {
    const completed = execution.run();
    await started.promise;
    let paused = false;
    const pause = execution.pause().then(() => { paused = true; });
    await pause; assert.equal(paused, true);
    const snapshot = execution.snapshot();
    finish.resolve();
    for (let count = 0; count < 100; count++) await Promise.resolve();
    assert.equal(execution.snapshot(), snapshot); assert.equal(files.size, 1);
    execution.resume();
    await output; await completed;
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "kept");
    assert.equal(files.size, 0);
  } finally { finish.resolve(); await fs.destroy(); }
});

test("a swallowed backend write failure still fails execution and closes files", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const reason = new Error("write outcome unknown");
  fs.write = async () => { throw reason; };
  let calls = 0;
  const commands = new CommandRegistry([{ name: "emit", execute: async context => {
    calls++;
    await assert.rejects(Promise.resolve(context.stdout.write(new Uint8Array([65]))), error => error === reason);
    return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('emit > /out; emit', { commands, fs, files });
  try {
    await assert.rejects(execution.run(), error => error === reason);
    assert.equal(calls, 1);
    assert.equal(execution.executionState, "failed");
    assert.throws(() => execution.snapshot(), /failed/i);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("substitutions and target expansions keep the enclosing descriptor scope", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const calls: string[] = [];
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: "path", execute: async context => { calls.push("path"); await context.stdout.write(new TextEncoder().encode("/out")); return { exitCode: 0 }; } },
    { name: "both", execute: async context => { await context.stdout.write(new TextEncoder().encode("value")); await context.stderr.write(new TextEncoder().encode("error")); return { exitCode: 0 }; } },
  ]);
  const source = '{ value=$(both 2> /err); emit "$value"; } > "$(path)"';
  let execution = new DurableExecution(source, { commands, fs, files });
  try {
    for (let count = 0; count < 110; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === "finished") break;
    }
    assert.equal(execution.executionState, "finished");
    assert.deepEqual(calls, ["path"]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "value");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/err")), "error");
    assert.equal(execution.result.stdout.length + execution.result.stderr.length, 0);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("retained input positions and input ceilings survive interpreter replacement", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in", new Uint8Array(70000).fill(65));
  try {
    for (const limited of [false, true]) {
      const files = new Map<string, FileBinding>();
      const counts: number[] = [];
      const commands = new CommandRegistry([{ name: "piece", execute: async context => {
        for await (const bytes of context.stdin) { counts.push(bytes.length); break; }
        return { exitCode: 0 };
      } }]);
      const source = '{ piece; piece; } < /in';
      let execution = new DurableExecution(source, { commands, fs, files, limits: limited ? { maxInputBytes: 65536 } : {} });
      const finish = async (): Promise<void> => {
        for (let count = 0; count < 70; count++) {
          const event = await execution.step();
          execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
          if (event.kind === "finished") break;
        }
      };
      if (limited) await assert.rejects(finish(), /input byte limit/i);
      else { await finish(); assert.equal(execution.executionState, "finished"); }
      assert.deepEqual(counts, limited ? [65536] : [65536, 4464]);
      assert.equal(files.size, 0);
    }
  } finally { await fs.destroy(); }
});

test("an in-flight command prevents descriptor handoff and cancellation closes its files", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const controller = new AbortController();
  const commands = new CommandRegistry([{ name: "gate", execute: async () => { started.resolve(); await finish.promise; return { exitCode: 0 }; } }]);
  const source = 'gate > /out';
  const execution = new DurableExecution(source, { commands, fs, files, signal: controller.signal });
  try {
    for (let count = 0; count < 10; count++) if ((await execution.step()).kind === "after-redirection") break;
    const checkpoint = execution.snapshot();
    const pending = execution.run();
    await started.promise;
    assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs, files }), /busy/i);
    const reason = new Error("cancel");
    const rejected = assert.rejects(pending, error => error === reason);
    controller.abort(reason);
    finish.resolve();
    await rejected;
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("descriptor validation rejects damaged snapshots without transferring ownership", async () => {
  const fs = createMemoryFuseFileSystem();
  const files = new Map<string, FileBinding>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: "effect", execute: () => { calls++; return { exitCode: 0 }; } }]);
  const source = 'effect > /out';
  const execution = new DurableExecution(source, { commands, fs, files });
  try {
    while ((await execution.step()).kind !== "after-redirection") { /* Stop with one open file. */ }
    const checkpoint = execution.snapshot();
    const id = [...files.keys()][0]!;
    const mutations: ((snapshot: Snapshot) => void)[] = [
      snapshot => { snapshot.fds["1"] = "absent"; },
      snapshot => { snapshot.fds["01"] = id; },
      snapshot => { snapshot.descriptions[id] = { kind: "file", mode: "w", position: "-1", bytes: [], cursor: 0 }; },
      snapshot => { snapshot.descriptions[id] = { kind: "file", mode: "w", position: "9223372036854775808", bytes: [], cursor: 0 }; },
      snapshot => { snapshot.descriptions[id] = { kind: "file", mode: "w", position: null, bytes: [], cursor: 0 }; },
      snapshot => { snapshot.descriptions.orphan = { kind: "file", mode: "r", position: "0", bytes: [], cursor: 0 }; },
      snapshot => { const frame = snapshot.frames.find(frame => frame.kind === "redirect")!; frame.resources = []; },
      snapshot => { const frame = snapshot.frames.find(frame => frame.kind === "redirect")!; frame.resources.push(id); },
      snapshot => { const frame = snapshot.frames.find(frame => frame.kind === "redirect")!; frame.saved["1"] = id; },
      snapshot => { snapshot.inputBytes = -1; },
    ];
    for (const mutate of mutations) {
      const snapshot = JSON.parse(checkpoint) as Snapshot;
      mutate(snapshot);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(snapshot), { commands, fs, files }), /snapshot/i);
      assert.equal(calls, 0);
      assert.equal(files.size, 1);
    }
    await execution.run();
    assert.equal(calls, 1);
    assert.equal(files.size, 0);
  } finally { await fs.destroy(); }
});

test("partial writes and appends preserve all bytes across descriptor aliases", async () => {
  const fs = createMemoryFuseFileSystem();
  const write = fs.write!.bind(fs);
  const append = fs.append!.bind(fs);
  fs.write = (ino, fh, offset, bytes, options) => write(ino, fh, offset, bytes.subarray(0, 2), options);
  fs.append = (ino, fh, bytes, options) => append(ino, fh, bytes.subarray(0, 2), options);
  const commands = new CommandRegistry([{ name: "both", execute: async context => {
    await Promise.all([context.stdout.write(new Uint8Array([0, 1, 255])), context.stderr.write(new Uint8Array([3, 4, 254]))]);
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('both > /out 2>&1; both >> /out 2>&1', { commands, fs });
    await execution.run();
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array([0, 1, 255, 3, 4, 254, 0, 1, 255, 3, 4, 254]));
    assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test("a command failure drains dispatched I/O before releasing the handle", async () => {
  const fs = createMemoryFuseFileSystem();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const write = fs.write!.bind(fs);
  fs.write = async (...args) => { started.resolve(); await finish.promise; return write(...args); };
  const reason = new Error("command failed");
  let output!: Promise<void>;
  const commands = new CommandRegistry([{ name: "emit", execute: async context => {
    output = Promise.resolve(context.stdout.write(new Uint8Array([65])));
    await started.promise;
    throw reason;
  } }]);
  const execution = new DurableExecution('emit > /out', { commands, fs });
  try {
    const rejected = assert.rejects(execution.run(), error => error === reason);
    await started.promise;
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(execution.files.size, 1);
    finish.resolve();
    await rejected;
    await output;
    assert.equal(execution.files.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array([65]));
  } finally { finish.resolve(); await fs.destroy(); }
});

test("a release failure is never retried and remaining files are still closed", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const execution = new DurableExecution('> /one 2> /two', { commands, fs });
  try {
    const reason = new Error("close outcome unknown");
    while (true) {
      const event = await execution.step();
      if (event.kind !== "before-close") continue;
      const binding = execution.files.get(event.binding)!;
      const release = binding.file.release.bind(binding.file);
      let calls = 0;
      binding.file.release = async () => { calls++; await release(); throw reason; };
      await assert.rejects(execution.run(), error => error === reason);
      await assert.rejects(execution.step(), error => error === reason);
      assert.equal(calls, 1);
      assert.equal(execution.files.size, 0);
      break;
    }
  } finally { await fs.destroy(); }
});

test("copied binding maps cannot reclaim a handle after release starts", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  const source = '> /out';
  const execution = new DurableExecution(source, { commands, fs });
  const finish = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  try {
    while ((await execution.step()).kind !== "before-close") { /* Retain a stale checkpoint before release. */ }
    const checkpoint = execution.snapshot();
    const files = new Map(execution.files);
    const binding = [...files.values()][0]!;
    const release = binding.file.release.bind(binding.file);
    binding.file.release = async () => { started.resolve(); await finish.promise; await release(); };
    const completed = execution.run();
    await started.promise;
    assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs, files }), /released|busy|Incompatible file close/i);
    finish.resolve();
    await completed;
    assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs, files }), /released/i);
  } finally { finish.resolve(); await fs.destroy(); }
});

test("redirected control constructs restore each boundary and unwind their descriptors", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: "emit", execute: async context => { await context.stdout.write(new TextEncoder().encode(context.args.join(" ") + "\n")); return { exitCode: 0 }; } },
    { name: "ok", execute: () => ({ exitCode: 0 }) },
    { name: "no", execute: () => ({ exitCode: 1 }) },
  ]);
  const fixtures: [string, string, string, number][] = [
    ['for x in a b; do emit "$x"; continue; done > /out; emit end', "a\nb\n", "end\n", 0],
    ['while ok; do emit once; break; done > /out; emit end', "once\n", "end\n", 0],
    ['until no; do emit once; break; done > /out; emit end', "once\n", "end\n", 0],
    ['if no; then emit bad; elif ok; then emit yes; else emit bad; fi > /out', "yes\n", "", 0],
    ['{ emit once; exit 7; } > /out; emit bad', "once\n", "", 7],
    ['f() { emit "$1"; return 6; }; f value > /out; emit "$?"', "value\n", "6\n", 0],
    ['emit "$value" > /out value=argument', " value=argument\n", "", 0],
  ];
  try {
    for (const [source, output, stdout, exitCode] of fixtures) {
      const files = new Map<string, FileBinding>();
      let execution = new DurableExecution(source, { commands, fs, files });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === "finished") break;
      }
      assert.equal(execution.executionState, "finished", source);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), output, source);
      assert.equal(new TextDecoder().decode(execution.result.stdout), stdout, source);
      assert.equal(execution.result.exitCode, exitCode, source);
      assert.equal(files.size, 0, source);
    }
  } finally { await fs.destroy(); }
});

test("redirection side effects respect the cumulative command ceiling", async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry();
  await writeFuseFile(fs, "/out", new Uint8Array([65]));
  try {
    const execution = new DurableExecution('> /out', { commands, fs, limits: { maxCommands: 0 } });
    await assert.rejects(execution.run(), /command limit/i);
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array([65]));
    assert.equal(execution.files.size, 0);
    const failed = new DurableExecution('< /absent; > /out', { commands, fs, limits: { maxCommands: 1 } });
    await assert.rejects(failed.run(), /command limit/i);
    assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array([65]));
  } finally { await fs.destroy(); }
});

test("closed stderr suppresses shell diagnostics without stopping later commands", async () => {
  const fs = createMemoryFuseFileSystem();
  const statuses: string[] = [];
  const commands = new CommandRegistry([{ name: "status", execute: context => { statuses.push(context.args[0]!); return { exitCode: 0 }; } }]);
  try {
    const execution = new DurableExecution('missing 2>&-; status "$?"; < /absent 2>&-; status "$?"; 2>&- < /absent; status "$?"', { commands, fs });
    await execution.run();
    assert.deepEqual(statuses, ["127", "1", "1"]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '/absent: No such file or directory\n');
  } finally { await fs.destroy(); }
});
