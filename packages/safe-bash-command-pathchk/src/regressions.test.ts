import assert from "node:assert/strict";
import test from "node:test";
import { createPathchkCommand } from "./index.js";

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { type CommandContext, createCommandArguments, FsError, shellValueFromBytes } from "safe-bash-contracts";

function fixture(args: string[] = [], input = "abcdef") {
  let diagnostic = "";
  const context: CommandContext = {
    command: "pathchk", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(input); } },
    stdout: { async write() {} },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } },
    signal: new AbortController().signal,
  };
  return { context, diagnostic: () => diagnostic };
}

test("pathchk propagates cancellation from filesystem calls", async () => {
  const run = fixture(["a/b"]);
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const context = { ...run.context, signal: controller.signal };
  context.fs.lookup = async () => { controller.abort(reason); throw reason; };
  await assert.rejects(async () => createPathchkCommand().execute(context), (error: unknown) => error === reason);
});

test("pathchk validates byte argument identity", async () => {
  const run = fixture(["shown"]);
  const values = createCommandArguments(["different"]);
  await assert.rejects(async () => createPathchkCommand().execute({ ...run.context, argumentValues: values }));
});

test("pathchk enforces the raw argument quota before portability diagnostics", async () => {
  const carrier = createCommandArguments(["-p", shellValueFromBytes(Uint8Array.of(255, 47, 97))]);
  for (const maxArgumentBytes of [4, 5]) {
    const run = fixture();
    try {
      assert.equal((await createPathchkCommand({ limits: { maxArgumentBytes } }).execute({
        ...run.context, args: carrier.args, argumentValues: carrier,
      })).exitCode, 1);
      assert.equal(run.diagnostic(), maxArgumentBytes === 4
        ? "pathchk: argument budget exceeded\n"
        : "pathchk: non-portable character '\\357' in file name ''$'\\357\\277\\275''/a'\n");
    } finally { await run.context.fs.destroy(); }
  }
});

test("pathchk allows timer cancellation with a frozen clock and no setImmediate", async () => {
  const run = fixture(Array.from({ length: 2048 }, () => "name"), "x\n".repeat(4096));
  const controller = new AbortController();
  const reason = new Error("timer cancellation");
  const context = { ...run.context, signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() { for (let i = 0; i < 2048; i++) yield new Uint8Array(); } } };
  const immediate = Object.getOwnPropertyDescriptor(globalThis, "setImmediate");
  const clock = Object.getOwnPropertyDescriptor(globalThis, "performance");
  Object.defineProperty(globalThis, "setImmediate", { configurable: true, value: undefined });
  Object.defineProperty(globalThis, "performance", { configurable: true, value: { now: () => 0 } });
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await assert.rejects(async () => createPathchkCommand().execute(context), (error: unknown) => error === reason); }
  finally {
    clearTimeout(timer);
    Object.defineProperty(globalThis, "setImmediate", immediate!);
    Object.defineProperty(globalThis, "performance", clock!);
  }
});

for (const length of [1, 100]) {
  test(`pathchk admits and looks up ${length} original argument bytes`, async () => {
    const run = fixture();
    const bytes = new Uint8Array(length).fill(255);
    const carrier = createCommandArguments([shellValueFromBytes(bytes)]);
    let lookedUp = false;
    run.context.fs.lookup = run.context.fs.statChild = async (_parent, name) => {
      assert.deepEqual(name, bytes);
      lookedUp = true;
      throw new FsError("ENOENT");
    };
    assert.equal((await createPathchkCommand({ limits: { maxArgumentBytes: length } }).execute({ ...run.context, args: carrier.args, argumentValues: carrier })).exitCode, 0);
    assert.equal(run.diagnostic(), "");
    assert.equal(lookedUp, true);
  });
}
