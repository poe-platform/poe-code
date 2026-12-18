import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLlmCommand } from "./command.js";
import { createLlmToolRegistry } from "./tool-registry.js";

async function fixture(args: string[], maxOutputBytes: number, stderr?: CommandContext["stderr"]) {
  const fs = createMemoryFuseFileSystem();
  const owners = new Set<Parameters<typeof fs.release>[1]>();
  const create = fs.createAnonymous!, release = fs.release;
  fs.createAnonymous = async (...args) => {const owner = await create(...args); owners.add(owner.fh); return owner;};
  fs.release = async (...args) => {await release(...args); owners.delete(args[1]);};
  const command = createLlmCommand({defaultModel: "fixture", limits: {maxOutputBytes},
    tools: createLlmToolRegistry([{name: "lookup", inputSchema: {}, implementation: () => ({output: "found"})}]),
    providers: [{name: "fixture", models: [{id: "fixture", capabilities: ["messages", "tools"]}],
      async *complete() {yield "ok"; return {usage: {input: 1, output: 2}};}}]});
  let stdout = "", diagnostic = "";
  try {
    const result = await command.execute({command: "llm", args, fs, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: stderr ?? {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    return {...result, stdout, stderr: diagnostic};
  } finally {
    assert.equal(owners.size, 0, "all anonymous spool owners are released");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
}

test("extraction admits its final newline against the response allowance", async () => {
  const limited = await fixture(["--extract", "hi"], 2);
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "ok");
  assert.match(limited.stderr, /output byte limit exceeded/);
  assert.deepEqual(await fixture(["--extract", "hi"], 3), {exitCode: 0, stdout: "ok\n", stderr: ""});
});

test("final usage shares the response allowance, including framing", async () => {
  for (const [limit, usage] of [
    [3, ""], [16, "Token usage: "], [23, "Token usage: 1 input"],
    [33, "Token usage: 1 input, 2 output"], [34, "Token usage: 1 input, 2 output\n"],
  ] as const) {
    const result = await fixture(["--usage", "hi"], limit);
    assert.equal(result.exitCode, limit === 34 ? 0 : 1);
    assert.equal(result.stdout, "ok\n");
    assert.equal(result.stderr, usage + (limit === 34 ? "" : "EFBIG: llm output byte limit exceeded\n"));
  }
});

for (const args of [["hi", "--usage", "-T", "lookup"], ["hi", "--usage", "-T", "lookup", "--no-stream"]]) {
  test(`${args.join(" ")} admits usage before spooling and does not charge replay twice`, async () => {
    const ordinary = await fixture(args, Infinity);
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.equal(ordinary.stderr, "Token usage: 1 input, 2 output\n");
    const exact = Buffer.byteLength(ordinary.stdout + ordinary.stderr);
    assert.deepEqual(await fixture(args, exact), ordinary);
    const limited = await fixture(args, Buffer.byteLength(ordinary.stdout));
    assert.equal(limited.exitCode, 1);
    assert.match(limited.stderr, /output byte limit exceeded/);
    assert.ok(!limited.stderr.includes("Token usage:"));
  });
}

test("usage admission stops before serializing details when the prefix cannot fit", async () => {
  for (const tools of [false, true]) {
    let serialized = 0, stderr = "";
    const command = createLlmCommand({defaultModel: "fixture", limits: {maxOutputBytes: 3},
      tools: createLlmToolRegistry([{name: "lookup", inputSchema: {}, implementation: () => ({output: "found"})}]),
      providers: [{name: "fixture", models: [{id: "fixture", capabilities: ["tools"]}], async *complete() {
        yield "ok";
        return {usage: {details: {toJSON() {serialized++; return {text: "é".repeat(8192)};}}}};
      }}]});
    const result = await command.execute({command: "llm", args: ["hi", "--usage", ...tools ? ["-T", "lookup"] : []],
      fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /output byte limit exceeded/);
    assert.equal(serialized, 0);
  }
});

test("usage waits for the diagnostic sink before producing the next chunk", async () => {
  let started!: () => void, resume!: () => void;
  const entered = new Promise<void>(resolve => {started = resolve;});
  const pending = new Promise<void>(resolve => {resume = resolve;});
  let writes = 0, stderr = "";
  const run = fixture(["hi", "--usage"], 34, {async write(bytes) {
    writes++;
    stderr += new TextDecoder().decode(bytes);
    if (writes === 1) {started(); await pending;}
  }});
  await entered;
  assert.equal(writes, 1);
  assert.equal(stderr, "Token usage: ");
  resume();
  assert.equal((await run).exitCode, 0);
  assert.equal(stderr, "Token usage: 1 input, 2 output\n");
});

for (const args of [["hi", "--usage"], ["hi", "--usage", "-T", "lookup"]]) {
  test(`${args.join(" ")} preserves the first diagnostic sink error`, async () => {
    const failure = new Error("usage destination closed");
    let writes = 0;
    await assert.rejects(fixture(args, Infinity, {async write() {writes++; throw failure;}}), error => error === failure);
    assert.equal(writes, 1);
  });
}
