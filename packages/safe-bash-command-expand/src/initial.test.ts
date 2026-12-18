import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, type CommandContext } from "safe-bash-contracts";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createExpandCommand, type ExpandCommandsOptions } from "./index.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

async function run(chunks: Uint8Array[], args = ["-i"], env = { LC_ALL: "C.UTF-8" },
  options: ExpandCommandsOptions = {}, context: Partial<CommandContext> = {}) {
  const values = createCommandArguments(args);
  const stdout: number[] = [];
  let stderr = "";
  const result = await createExpandCommand(options).execute({
    command: "expand", args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() { yield* chunks; } },
    stdout: { async write(bytes) { stdout.push(...bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
    ...context,
  });
  return { exitCode: result.exitCode, stdout: Uint8Array.from(stdout), stderr };
}

// GNU coreutils 9.11 expand.c uses c32issep: locale blanks excluding
// nonbreaking spaces. U+3000 occupies two columns; U+2003 occupies one.
for (const [input, expected] of [
  ["\u3000\tX", "\u3000      X"],
  ["\u2003\tX", "\u2003       X"],
  [" \t\u3000 \u2003\tX\tY", "        \u3000 \u2003    X\tY"],
  ["X\t\u3000\n\u2003\tY", "X\t\u3000\n\u2003       Y"],
] as const) {
  test(`expand initial blanks across every byte boundary: ${JSON.stringify(input)}`, async () => {
    const bytes = encode(input);
    for (const args of [["-i"], ["--initial"]]) {
      for (let split = 0; split <= bytes.length; split++) {
        assert.deepEqual(await run([bytes.subarray(0, split), bytes.subarray(split)], args), {
          exitCode: 0, stdout: encode(expected), stderr: "",
        }, `split ${split}`);
      }
      assert.deepEqual(await run(Array.from(bytes, byte => Uint8Array.of(byte)), args), {
        exitCode: 0, stdout: encode(expected), stderr: "",
      });
    }
  });
}

test("expand recognizes the locale blank set but excludes nonbreaking spaces and controls", async () => {
  for (const blank of ["\u1680", "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2008", "\u2009", "\u200a", "\u205f", "\u3000"]) {
    const result = await run([encode(blank + "\tX")]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdout, encode(blank + " ".repeat(blank === "\u3000" ? 6 : 7) + "X"));
  }
  for (const nonblank of ["\u00a0", "\u2007", "\u202f", "\0", "a", "\b", "\v", "\f", "\r", "\u2028", "\u2029"]) {
    const input = encode("\u2003" + nonblank + "\tX\n\u3000\tY");
    assert.deepEqual(await run([input]), {
      exitCode: 0, stdout: encode("\u2003" + nonblank + "\tX\n\u3000      Y"), stderr: "",
    });
  }
});

test("expand initial classification follows C versus UTF-8 without changing default conversion", async () => {
  for (const [prefix, width] of [["\u3000", 2], ["\u2003", 1]] as const) {
    for (const locale of ["C", "POSIX", "C.UTF-8"]) {
      const input = encode(prefix + "\tX");
      const spaces = 8 - (locale === "C.UTF-8" ? width : encode(prefix).length);
      for (const args of [[], ["-i"], ["--initial"]]) {
        assert.deepEqual(await run([input], args, { LC_ALL: locale }), {
          exitCode: 0, stdout: encode(prefix + (args.length && locale !== "C.UTF-8" ? "\t" : " ".repeat(spaces)) + "X"), stderr: "",
        });
      }
    }
  }
});

test("expand preserves malformed and incomplete blank encodings", async () => {
  for (const bytes of [[0xe3, 0x80], [0xe3, 0x20, 0x80], [0xff], [0xe0, 0x80, 0xa0]]) {
    const input = Uint8Array.of(...bytes, 9, 88);
    assert.deepEqual(await run(Array.from(input, byte => Uint8Array.of(byte))), {
      exitCode: 0, stdout: input, stderr: "",
    });
  }
});

test("expand retains initial-only state across files but ends incomplete encodings at EOF", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/blank", encode("\u3000"));
  await writeFuseFile(fs, "/tail", encode("\tX"));
  await writeFuseFile(fs, "/newline", encode("\t\n\u2003"));
  assert.deepEqual(await run([], ["-i", "/blank", "/tail", "/newline", "/tail"], undefined, {}, { fs }), {
    exitCode: 0, stdout: encode("\u3000      X\t\n\u2003       X"), stderr: "",
  });
  await writeFuseFile(fs, "/blank", Uint8Array.of(0xe3, 0x80));
  assert.deepEqual(await run([], ["-i", "/blank", "/tail"], undefined, {}, { fs }), {
    exitCode: 0, stdout: Uint8Array.of(0xe3, 0x80, 9, 88), stderr: "",
  });
});

test("expand Unicode blanks keep byte admission and emitted-space work limits", async () => {
  const input = [encode("\u3000\tX")];
  const admitted = await run(input, undefined, undefined, { limits: { maxInputBytes: 5, maxOutputBytes: 10, maxSteps: 14 } });
  assert.deepEqual(admitted, { exitCode: 0, stdout: encode("\u3000      X"), stderr: "" });
  for (const [limits, label] of [
    [{ maxInputBytes: 4 }, "input"], [{ maxChunkBytes: 4 }, "chunk"],
    [{ maxOutputBytes: 9 }, "output"], [{ maxSteps: 13 }, "step"],
  ] as const) {
    const result = await run(input, undefined, undefined, { limits });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`${label} limit exceeded`), result.stderr);
    if (label === "input" || label === "chunk" || label === "output") assert.equal(result.stdout.length, 0);
  }
});

test("expand streams a blank prefix with backpressure before reading more input", async () => {
  let release!: () => void, started!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const writing = new Promise<void>(resolve => { started = resolve; });
  let reads = 0;
  const output: number[] = [];
  const done = run([], undefined, undefined, {}, {
    stdin: { async *[Symbol.asyncIterator]() {
      reads++;
      yield encode("\u3000");
      reads++;
      yield encode("\tX");
    } },
    stdout: { async write(bytes) {
      output.push(...bytes);
      started();
      await blocked;
    } },
  });
  try {
    await writing;
    assert.equal(reads, 1);
    assert.deepEqual(Uint8Array.from(output), encode("\u3000"));
  } finally { release(); }
  const result = await done;
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(Uint8Array.from(output), encode("\u3000      X"));
});

test("expand stops and closes its input on EPIPE during Unicode-prefix tab output", async () => {
  let reads = 0, closed = false;
  const result = await run([], undefined, undefined, { limits: { maxChunkBytes: 5 } }, {
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        reads++;
        yield encode("\u3000\tX");
        reads++;
        yield encode("unread");
      } finally { closed = true; }
    } },
    stdout: { async write() { throw new FsError("EPIPE"); } },
  });
  assert.equal(result.exitCode, 141);
  assert.equal(result.stderr, "");
  assert.equal(reads, 1);
  assert.equal(closed, true);
});

test("expand cancels at its 4096-step quantum while expanding after a Unicode blank", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel expansion");
  let checkpoints = 0, closed = false;
  registerYieldCheckpoint(controller.signal, () => {
    checkpoints++;
    controller.abort(reason);
  });
  await assert.rejects(run([], ["-i", "-t", "4096"], undefined, {}, {
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      try { yield encode("\u3000\t"); }
      finally { closed = true; }
    } },
  }), error => error === reason);
  assert.equal(checkpoints, 1);
  assert.equal(closed, true);
});
