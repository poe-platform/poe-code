import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

async function evaluate(stdin: ByteSource, args: string[] = [], context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createBcCommand().execute({
      command: "bc", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
      stdin, signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...context,
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const freshView of [false, true]) {
  test(`bc consumes reused input before requesting another ${freshView ? "view" : "chunk"}`, async () => {
    const stdin = (async function* () {
      const byte = new Uint8Array(1);
      for (const value of new TextEncoder().encode("1+2\n")) {
        byte[0] = value;
        yield freshView ? byte.subarray() : byte;
      }
    })();
    assert.deepEqual(await evaluate(stdin), { exitCode: 0, stdout: "3\n", stderr: "" });
  });
}

for (const padding of [0, 4092, 65536]) {
  test(`bc preserves a ${padding + 4}-byte chunk changed at iterator completion`, async () => {
    const stdin = (async function* () {
      const bytes = new TextEncoder().encode(" ".repeat(padding) + "1+2\n");
      yield bytes;
      bytes.fill(32);
    })();
    assert.deepEqual(await evaluate(stdin), { exitCode: 0, stdout: "3\n", stderr: "" });
  });
}

for (const width of [1, 37, 4095, 4096, 4097]) {
  test(`bc preserves BOM and UTF-8 across ${width}-byte fragments`, async () => {
    const padding = " ".repeat(4085);
    const bytes = Buffer.concat([
      Buffer.from('\ufeffprint "' + padding + '😃é豚\ufeff'),
      Buffer.from([0xf0, 0x9f, 0x80, 0x41, 0xf0, 0x9f]),
      Buffer.from('"\n'),
    ]);
    const stdin = (async function* () {
      const buffer = new Uint8Array(width);
      yield new Uint8Array();
      for (let i = 0; i < bytes.length; i += width) {
        const part = bytes.subarray(i, i + width);
        buffer.set(part);
        yield buffer.subarray(0, part.length);
      }
      buffer.fill(32);
      yield new Uint8Array();
    })();
    assert.deepEqual(await evaluate(stdin, [], { env: { BC_LINE_LENGTH: "0" } }), {
      exitCode: 0, stdout: padding + "😃é豚\ufeff�A�", stderr: "",
    });
  });
}

test("bc preserves split UTF-8 when switching from small to large borrowed chunks", async () => {
  const padding = " ".repeat(4096);
  const stdin = (async function* () {
    const bytes = Buffer.concat([Buffer.from('print "'), Uint8Array.of(0xe2)]);
    yield bytes;
    bytes.fill(32);
    const large = Buffer.concat([Uint8Array.of(0x82, 0xac), Buffer.from(padding + '"\n')]);
    yield large;
    large.fill(32);
    yield Buffer.from("1+2\n");
  })();
  assert.deepEqual(await evaluate(stdin, [], { env: { BC_LINE_LENGTH: "0" } }), { exitCode: 0, stdout: "€" + padding + "3\n", stderr: "" });
});

test("bc flushes incomplete UTF-8 at EOF", async () => {
  const stdin = (async function* () {
    yield Buffer.from("1+2\n");
    yield Uint8Array.of(0xf0);
    yield Uint8Array.of(0x9f);
  })();
  assert.deepEqual(await evaluate(stdin), {
    exitCode: 0, stdout: "3\n", stderr: "(standard_in) 2: illegal character: �\n",
  });
});

test("bc resets decoding for each file and stdin while retaining source order", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/first", new TextEncoder().encode("\ufeffa=1\n"));
    await writeFuseFile(fs, "/second", new TextEncoder().encode("\ufeffa+=2\n"));
    assert.deepEqual(await evaluate(toByteSource("\ufeffa\n"), ["/first", "/second"], { fs }), {
      exitCode: 0, stdout: "3\n", stderr: "",
    });
  } finally { await fs.destroy(); }
});

// Recorded GNU bc 1.07.1 results. File boundaries end tokens, not grammar.
for (const [name, first, second, input, stdout, diagnostic = false] of [
  ["expression", "1+", "2\n", "4\n", "3\n4\n"],
  ["assignment", "a=", "2\na\n", "a+1\n", "2\n3\n"],
  ["function", "define f(x){\n", "return x+1;\n}\n", "f(3)\n", "4\n"],
  ["block", "{a=2;", "a+=3;a}\n", "a\n", "5\n5\n"],
  ["comment", "1+/*start", "end*/2\n", "4\n", "3\n4\n"],
  ["comment closing delimiter", "/*start*", "/2\n", "4\n", "2\n4\n"],
  ["comment closing delimiter into stdin", "/*start*", "", "/2\n4\n", "2\n4\n"],
  ["final stdin", "1+", "", "2\n4\n", "3\n4\n"],
  ["function into stdin", "define f(x){\n", "", "return x+1;\n}\nf(3)\n", "4\n"],
  ["comment into stdin", "/*start", "", "end*/2\n4\n", "2\n4\n"],
  ["separate statements", "a=2\n", "a+=3;a\n", "a\n", "5\n5\n"],
  ["separate function", "define f(x){return x+1;}\n", "f(3)\n", "f(4)\n", "4\n5\n"],
  ["split number", "12", "34\n", "4\n", "4\n", true],
  ["split identifier", "abc", "def=2\nabcdef\n", "4\n", "0\n4\n", true],
  ["split string", '"ab', 'cd"\n', "4\n", "4\n", true],
  ["split continued number", "12\\\n", "34\n", "4\n", "4\n", true],
  ["whole number", "1234\n", "", "4\n", "1234\n4\n"],
  ["whole identifier", "abcdef=2\nabcdef\n", "", "4\n", "2\n4\n"],
  ["whole string", '"abcd"\n', "", "4\n", "abcd4\n"],
  ["whole continued number", "12\\\n34\n", "", "4\n", "1234\n4\n"],
] as const) {
  for (const width of [1, 4096]) {
    test(`bc preserves source boundaries: ${name}, ${width}-byte stdin`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/first", Buffer.from(first));
        await writeFuseFile(fs, "/second", Buffer.from(second));
        const stdin = (async function* () {
          const bytes = Buffer.from(input);
          for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width);
        })();
        const result = await evaluate(stdin, ["first", "second"], { fs });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stdout, stdout);
        assert.equal(Boolean(result.stderr), diagnostic);
      } finally { await fs.destroy(); }
    });
  }
}

test("bc preserves the borrowed remainder after read() and admits each byte once", async () => {
  const fs = createMemoryFuseFileSystem();
  const program = Buffer.from("read()\n");
  const totals: number[] = [];
  try {
    await writeFuseFile(fs, "/program", program);
    const stdin = (async function* () {
      const buffer = Buffer.from("7\n1+");
      yield buffer;
      buffer.set(Buffer.from("2\n"));
      yield buffer.subarray(0, 2);
      buffer.fill(32);
    })();
    assert.deepEqual(await evaluate(stdin, ["/program"], {
      fs, inputBudget: { maxBytes: program.length + 6, check(total) { totals.push(total); } },
    }), { exitCode: 0, stdout: "7\n3\n", stderr: "" });
    assert.deepEqual(totals, [program.length, program.length + 4, program.length + 6]);
  } finally { await fs.destroy(); }
});

for (const padding of [0, 4096]) {
  test(`bc preserves completed output before cancellation after reading ${padding + 4} bytes`, async () => {
    const controller = new AbortController();
    const reason = new Error("cancel program collection");
    let closed = false;
    const stdin = (async function* () {
      try {
        yield Buffer.from(" ".repeat(padding) + "1+2\n");
        controller.abort(reason);
        yield Buffer.from("9\n");
        assert.fail("must stop reading after cancellation");
      } finally { closed = true; }
    })();
    let stdout = "";
    await assert.rejects(evaluate(stdin, [], {
      signal: controller.signal,
      stdout: { async write(bytes) {
        assert.equal(controller.signal.aborted, false, "must not write after cancellation");
        stdout += new TextDecoder().decode(bytes);
      } },
      stderr: { async write() { assert.fail("must not diagnose cancellation"); } },
    }), error => error === reason);
    assert.equal(closed, true);
    assert.equal(stdout, "3\n");
  });
}
