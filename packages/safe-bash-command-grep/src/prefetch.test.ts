import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, FsError } from "safe-bash-contracts";
import { createGrepCommands } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree");
  for (const name of ["a", "b", "c", "d", "e", "f"]) await writeFuseFile(fs, `/tree/${name}`, new TextEncoder().encode(`${name} needle\n`));
  return fs;
}

async function execute(fs: Awaited<ReturnType<typeof fixture>>, args: string[], stdout: (bytes: Uint8Array) => Promise<void>, signal = new AbortController().signal, stderr: (bytes: Uint8Array) => Promise<void> = async () => {}) {
  const values = createCommandArguments(args);
  return createGrepCommands()[0]!.execute({
    command: "grep", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource("needle\n"), stdinIsDefault: true,
    stdout: { write: stdout }, stderr: { write: stderr }, signal,
  });
}

for (const [args, expected] of [
  [["-r", "needle", "/tree"], 2],
  [["-rq", "needle", "/tree"], 1],
  [["-r", "needle", "/tree/a", "/tree/b", "-"], 1],
] as const) test(`bounded first reads ${args.join(" ")}`, async () => {
  const fs = await fixture();
  const read = fs.read.bind(fs);
  let releaseRead!: () => void;
  const gate = new Promise<void>(resolve => { releaseRead = resolve; });
  let reads = 0, output = "";
  fs.read = async (...args) => { reads++; await gate; return read(...args); };
  const result = execute(fs, [...args], async bytes => { output += new TextDecoder().decode(bytes); });
  // Let traversal and first reads settle while every read is held.
  for (let turn = 0; turn < 30; turn++) await new Promise<void>(resolve => setImmediate(resolve));
  const started = reads;
  releaseRead();
  assert.equal((await result).exitCode, 0);
  assert.equal(started, expected);
  if (expected === 2) assert.equal(output, ["a", "b", "c", "d", "e", "f"].map(name => `/tree/${name}:${name} needle\n`).join(""));
});

test("output failure aborts pending reads and awaits handle cleanup", async () => {
  const fs = await fixture();
  const read = fs.read.bind(fs), release = fs.release.bind(fs);
  const opened = new Set<Parameters<typeof fs.read>[1]>();
  let closed = 0, aborted = 0;
  let firstInode: Parameters<typeof fs.read>[0] | undefined;
  fs.release = async (...args) => { await new Promise<void>(resolve => setImmediate(resolve)); await release(...args); closed++; };
  fs.read = async (...args) => {
    opened.add(args[1]);
    firstInode ??= args[0];
    if (args[0] === firstInode) return read(...args);
    const signal = args[4]!.signal!;
    await new Promise<void>((_resolve, reject) => {
      const abort = () => { aborted++; reject(signal.reason); };
      if (signal.aborted) abort();
      else signal.addEventListener("abort", abort, { once: true });
    });
    return new Uint8Array();
  };
  const result = await execute(fs, ["-r", "needle", "/tree"], async () => { throw new Error("closed output"); });
  assert.equal(result.exitCode, 2);
  assert.equal(opened.size, 2);
  assert.equal(aborted, 1);
  assert.equal(closed, opened.size);
});


test("traversal diagnostics follow earlier output and precede later output", async () => {
  const fs = await fixture();
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (parent, name, options) => {
    if (new TextDecoder().decode(name) === "b") throw new FsError("EACCES");
    return lookup(parent, name, options);
  };
  const events: string[] = [];
  const result = await execute(fs, ["-r", "needle", "/tree"], async bytes => {
    events.push(`out:${new TextDecoder().decode(bytes)}`);
  }, undefined, async bytes => { events.push(`err:${new TextDecoder().decode(bytes)}`); });
  assert.equal(result.exitCode, 2);
  assert.equal(events[0], "out:/tree/a:a needle\n");
  assert.match(events[1]!, /^err:.*EACCES/);
  assert.equal(events.slice(2).join(""), ["c", "d", "e", "f"].map(name => `out:/tree/${name}:${name} needle\n`).join(""));
});

test("caller cancellation awaits every pending handle release", async () => {
  const fs = await fixture();
  const controller = new AbortController();
  const release = fs.release.bind(fs);
  let reads = 0, closed = 0;
  fs.release = async (...args) => {
    await new Promise<void>(resolve => setImmediate(resolve));
    await release(...args);
    closed++;
  };
  fs.read = async (...args) => {
    reads++;
    const signal = args[4]!.signal!;
    await new Promise<void>((_resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
    return new Uint8Array();
  };
  const result = execute(fs, ["-r", "needle", "/tree"], async () => {}, controller.signal);
  for (let turn = 0; turn < 30; turn++) await new Promise<void>(resolve => setImmediate(resolve));
  const reason = new Error("stop");
  const rejected = assert.rejects(result, error => error === reason);
  controller.abort(reason);
  await rejected;
  assert.equal(reads, 2);
  assert.equal(closed, reads);
});


test("prefetch retains inherited and nonenumerable context properties", async () => {
  const fs = await fixture();
  const values = createCommandArguments(["-r", "needle", "/tree"]);
  let stdout = "";
  const context = Object.create({ command: "grep", args: values.args, argumentValues: values,
    stdin: toByteSource(""), stdinIsDefault: true,
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() {} }, signal: new AbortController().signal,
  }, { cwd: { value: "/" }, env: { value: {} }, fs: { value: fs } });
  const result = await createGrepCommands()[0]!.execute(context);
  assert.equal(result.exitCode, 0);
  assert.equal(stdout, ["a", "b", "c", "d", "e", "f"].map(name => `/tree/${name}:${name} needle\n`).join(""));
});
