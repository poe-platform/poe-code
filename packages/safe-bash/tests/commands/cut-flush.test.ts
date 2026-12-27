import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { textCommands } from "../../src/commands/text.js";
import { fixture } from "./helpers.js";

for (const [args, expected, tail] of [
  [["-f1"], "first\n", "partial\n"],
  [["-f1-2"], "first\tsecond\n", "partial\tend\n"],
  [["-b1"], "f\n", "p\n"],
  [["-c1"], "f\n", "p\n"],
  [["-s", "-f1"], "first\n", "partial\n"],
] as const) {
  test(`cut ${args.join(" ")} flushes completed records before requesting more input`, async () => {
    const written: Uint8Array[] = [];
    let closed = false;
    const command = textCommands().find(command => command.name === "cut")!;
    const result = await command.execute({
      command: "cut", args, cwd: "/work", env: {}, fs: await fixture(),
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try {
          yield Buffer.from("first\tsecond\tthird\npartial");
          assert.equal(Buffer.concat(written).toString(), expected);
          yield Buffer.from("\tend\n");
        } finally { closed = true; }
      } },
      stdout: { async write(bytes) { written.push(bytes); } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(closed, true);
    assert.equal(Buffer.concat(written).toString(), expected + tail);
  });
}

for (const synchronous of [false, true]) {
  test(`cut stops an unending ${synchronous ? "synchronous" : "asynchronous"} source after output cancellation`, async () => {
    let reads = 0;
    let closed = false;
    const controller = new AbortController();
    const reason = new Error("consumer has enough records");
    const next = (): IteratorResult<Uint8Array> => {
      assert.equal(reads++, 0, "cut requested more input before offering its completed records");
      return { done: false, value: Buffer.from("first\tsecond\n") };
    };
    const iterator = {
      ...(synchronous ? { tryNextSync: next } : {}),
      async next() { return next(); },
      async return() { closed = true; return { done: true as const, value: undefined }; },
    };
    const command = textCommands().find(command => command.name === "cut")!;
    const stdin = { abortSignal: controller.signal, [Symbol.asyncIterator]() { return iterator; } };
    await assert.rejects(async () => command.execute({
      command: "cut", args: ["-f1"], cwd: "/work", env: {}, fs: await fixture(),
      signal: controller.signal,
      stdin,
      stdout: { async write(bytes) {
        assert.equal(Buffer.from(bytes).toString(), "first\n");
        controller.abort(reason);
      } },
      stderr: { async write(bytes) { assert.fail(Buffer.from(bytes).toString()); } },
    }), error => error === reason);
    assert.equal(reads, 1);
    assert.equal(closed, true);
  });
}

test("cut lets head stop a source whose projected output does not fill its buffer", async t => {
  const shell = new Shell({ fs: await fixture(), cwd: "/work" }).use(standardCommands());
  t.after(() => shell.dispose());
  // Load the downstream command before measuring upstream demand.
  await shell.exec("head -n0", { stdin: "" });
  let reads = 0;
  let closed = false;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      while (true) {
        assert.ok(++reads <= 8, "pipeline kept requesting input after head had enough records");
        yield Buffer.from("first\tsecond\n".repeat(100));
      }
    } finally { closed = true; }
  } };
  const result = await shell.exec("cut -f1 | head -n10", { stdin });
  assert.equal(result.stdout, "first\n".repeat(10));
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.ok(reads <= 8, `consumed ${reads} chunks`);
  assert.equal(closed, true);
});

for (const [source, limit] of [
  ["cut -f1", "maxOutputBytes"],
  ["cut -f1 | wc -l", "maxPipelineBytes"],
] as const) {
  test(`cut flush preserves ${limit} failures and closes its input`, async t => {
    const shell = new Shell({ fs: await fixture(), cwd: "/work" }).use(standardCommands());
    t.after(() => shell.dispose());
    let closed = false;
    const stdin = { async *[Symbol.asyncIterator]() {
      try {
        yield Buffer.from("first\tsecond\n");
        yield Buffer.from("last\tend\n");
      } finally { closed = true; }
    } };
    await assert.rejects(shell.exec(source, { stdin, limits: { [limit]: 10 } }),
      error => error instanceof ShellLimitError && error.limit === limit);
    assert.equal(closed, true);
  });
}
