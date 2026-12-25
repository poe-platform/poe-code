import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommandArguments, type ByteSource } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

// GNU bc executes completed input lines before requesting the next line.
for (const args of [[], ["-"]]) {
  test(`bc answers successive requests before stdin closes: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    let closed = false;
    const stdin = (async function* () {
      try {
        yield Buffer.from("a=4; a*2\n");
        assert.equal(stdout, "8\n", "first response precedes the next request");
        yield Buffer.from("a+1\n");
        assert.equal(stdout, "8\n5\n");
        yield Buffer.from("quit\n");
        assert.fail("quit must not request more input");
      } finally { closed = true; }
    })();
    try {
      const result = await createBcCommand().execute({
        command: "bc", args: createCommandArguments(args).args, cwd: "/", env: {}, fs, stdin,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ ...result, stdout, stderr, closed }, { exitCode: 0, stdout: "8\n5\n", stderr: "", closed: true });
    } finally { await fs.destroy(); }
  });
}

for (const program of ["1\nquit\n", "1\nquit", "1\nhalt\n", "1\n"]) {
  test(`bc preserves file ordering and completed output: ${JSON.stringify(program)}`, async (t) => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/first", Buffer.from(program));
    const lookup = t.mock.method(fs, "lookup");
    let stdout = "", stderr = "";
    const stdin: ByteSource = { [Symbol.asyncIterator]() { throw new Error("must not read stdin"); } };
    try {
      const result = await createBcCommand().execute({
        command: "bc", args: createCommandArguments(["first", "missing"]).args, cwd: "/", env: {}, fs, stdin,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.equal(stdout, "1\n");
      const stops = program.includes("quit") || program.includes("halt");
      assert.equal(result.exitCode, stops ? 0 : 1);
      if (stops) {
        assert.equal(stderr, "");
        assert.ok(lookup.mock.calls.every(call => new TextDecoder().decode(call.arguments[1]) !== "missing"));
      } else assert.match(stderr, /missing/);
    } finally { await fs.destroy(); }
  });
}

test("bc flushes a prompt before read() and resumes parsing the same stdin chunk", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  const stdin = (async function* () {
    yield Buffer.from('print "number: "; a=read(); a*2\n');
    assert.equal(stdout, "number: ");
    yield Buffer.from("7\na+1\n");
  })();
  try {
    const result = await createBcCommand().execute({
      command: "bc", args: createCommandArguments([]).args, cwd: "/", env: {}, fs, stdin,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "number: 14\n8\n", stderr: "" });
  } finally { await fs.destroy(); }
});

for (const [name, parts, stdout] of [
  ["if", ["if (1) 3\n", "4\n"], "3\n4\n"],
  ["function", ["define f(x) {\n", "return(x*2)\n", "}\nf(3)\n"], "6\n"],
  ["continued tokens", ["1\\\n", "2\n"], "12\n"],
  ["continued comment delimiters", ["/\\\n", "* hidden *\\\n", "/3\n"], "3\n"],
  ["continued hash comments", ["# hidden\\\n", "2\n", "3\n"], "3\n"],
  ["multiline string", ['print "é\n', '🙂"\n'], "é\n🙂"],
  ["syntax recovery", ["1+\n", "3\n"], "3\n"],
] as const) {
  test(`bc parses streamed ${name} without requesting a later line to emit the result`, async () => {
    const fs = createMemoryFuseFileSystem();
    let output = "", stderr = "";
    const stdin = (async function* () {
      for (const part of parts) {
        // Deliberately reuse one byte so parsing cannot depend on retained views.
        const byte = new Uint8Array(1);
        for (const value of Buffer.from(part)) { byte[0] = value; yield byte; }
      }
      assert.equal(output, stdout);
    })();
    try {
      const result = await createBcCommand().execute({
        command: "bc", args: createCommandArguments([]).args, cwd: "/", env: {}, fs, stdin,
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ ...result, stdout: output, stderr }, {
        exitCode: 0, stdout, stderr: name === "syntax recovery" ? "(standard_in) 2: syntax error\n" : "",
      });
    } finally { await fs.destroy(); }
  });
}

for (const limits of [{ maxInputBytes: 2 }, { maxOutputBytes: 2 }]) {
  test(`bc retains completed output and cumulative stream quotas: ${JSON.stringify(limits)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "", closed = false;
    const stdin = (async function* () {
      try {
        yield Buffer.from("1\n");
        assert.equal(stdout, "1\n");
        yield Buffer.from("2\n");
        assert.fail("must stop reading after the limit is reached");
      } finally { closed = true; }
    })();
    try {
      const result = await createBcCommand(limits).execute({
        command: "bc", args: createCommandArguments([]).args, cwd: "/", env: {}, fs, stdin,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ ...result, stdout, stderr, closed }, {
        exitCode: 1, stdout: "1\n", closed: true,
        stderr: `bc: ${"maxInputBytes" in limits ? "input" : "output"} exceeds maximum size (2 bytes)\n`,
      });
    } finally { await fs.destroy(); }
  });
}

test("bc waits for stdout before requesting more input", async () => {
  const fs = createMemoryFuseFileSystem();
  let release!: () => void, started!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const writing = new Promise<void>(resolve => { started = resolve; });
  let reads = 0;
  const stdin = (async function* () {
    reads++;
    yield Buffer.from("1\n");
    reads++;
    yield Buffer.from("quit\n");
  })();
  const execution = createBcCommand().execute({
    command: "bc", args: createCommandArguments([]).args, cwd: "/", env: {}, fs, stdin,
    stdout: { async write(bytes) { assert.equal(Buffer.from(bytes).toString(), "1\n"); started(); await pending; } },
    stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    signal: new AbortController().signal,
  });
  try {
    await writing;
    assert.equal(reads, 1);
    release();
    assert.deepEqual(await execution, { exitCode: 0 });
    assert.equal(reads, 2);
  } finally { release(); await execution; await fs.destroy(); }
});
