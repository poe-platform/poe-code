import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "safe-bash-contracts/errors";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";

// ExifTool 13.59, -echo[NUM] TEXT: literal UTF-8 plus a newline;
// only -echo3/-echo4 substitute the exact ${status} token.
const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b744558745469746c650048656c6c6fcdcfc0cf0000000a74455874417574686f72004164619d950bf40000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex");
async function setup() {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.png", png);
  const events: [string, Buffer][] = [];
  const controller = new AbortController();
  let reads = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { reads++; return read(...args); };
  const context = { command: "exiftool", fs, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { events.push(["stdout", Buffer.from(bytes)]); } },
    stderr: { async write(bytes: Uint8Array) { events.push(["stderr", Buffer.from(bytes)]); } },
  };
  return { fs, context, events, controller, reads: () => reads,
    async invoke(args: readonly string[], options?: ExiftoolCommandOptions) {
      const result = await createExiftoolCommand(options).execute({ ...context, args });
      return { ...result, stdout: Buffer.concat(events.filter(([stream]) => stream === "stdout").map(([, bytes]) => bytes)).toString(),
        stderr: Buffer.concat(events.filter(([stream]) => stream === "stderr").map(([, bytes]) => bytes)).toString() };
    },
  };
}

test("echo messages preserve bytes, stream order and restricted status substitution", async () => {
  const run = await setup();
  const literal = "é🙂\t\0\r\n\\n $Title ${status} ${status;system('bad')}";
  const result = await run.invoke(["-echo4", "done=${status}/${status}", "-echo", "before", "-echo2", "diagnostic", "-echo1", literal,
    "-echo3", literal, "-q", "-q", "-s3", "-Title", "a.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(run.events, [
    ["stdout", Buffer.from("before\n")], ["stderr", Buffer.from("diagnostic\n")], ["stdout", Buffer.from(literal + "\n")],
    ["stdout", Buffer.from("Hello\n")], ["stderr", Buffer.from("done=0/0\n")], ["stdout", Buffer.from(literal.replace("${status}", "0") + "\n")],
  ]);
  assert.deepEqual(Buffer.from(await readFuseFile(run.fs, "/a.png")), png);
});

test("post-processing echoes use the failure status after file errors and warnings", async () => {
  for (const args of [["missing.png"], ["-q", "-q", "-Orientation=invalid", "a.png"]]) {
    const run = await setup();
    const result = await run.invoke(["-echo", "before", "-echo3", "status=${status}", "-echo4", "error=${status}", ...args]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "before\nstatus=1\n");
    assert.ok(result.stderr.endsWith("error=1\n"), result.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(run.fs, "/a.png")), png);
  }
});

test("echo text never acquires argument-file or flag authority", async () => {
  const run = await setup();
  await writeFuseFile(run.fs, "/args", new TextEncoder().encode("-echo\n-@\n-echo2\n--\n-s3\n-Title\na.png\n"));
  assert.deepEqual(await run.invoke(["-@", "args"]), { exitCode: 0, stdout: "-@\nHello\n", stderr: "--\n" });
  const empty = await setup();
  assert.deepEqual(await empty.invoke(["-echo", "", "-s3", "-Title", "a.png"]), { exitCode: 0, stdout: "\nHello\n", stderr: "" });
});

test("earlier echoes precede option diagnostics and missing values are rejected", async () => {
  for (const bad of ["-unsupported", "-echo", "-echo1", "-echo2", "-echo3", "-echo4"]) {
    const run = await setup();
    const result = await run.invoke(["-echo", "before", "a.png", bad]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "before\n");
    assert.ok(result.stderr.includes(bad), result.stderr);
    assert.equal(run.reads(), 0);
  }
});

test("echo SDK accepts ordered messages and sync execution defers to the stream-capable path", async () => {
  const run = await setup();
  const { args } = createExiftoolArguments({ files: ["a.png"], tags: ["Title"], style: "values",
    echo: [{ number: 1, text: "before" }, { number: 2, text: "diagnostic" }, { number: 3, text: "done=${status}" }, { number: 4, text: "status=${status}" }],
  }, { signal: run.context.signal });
  assert.deepEqual(await run.invoke(args), { exitCode: 0, stdout: "before\nHello\ndone=0\n", stderr: "diagnostic\nstatus=0\n" });
  let reads = 0;
  assert.equal(evalSyncExiftool(undefined, args, () => { reads++; return png; }), undefined);
  assert.equal(reads, 0);
  assert.throws(() => createExiftoolArguments({ files: ["a.png"], echo: [{ number: 5 as 1, text: "bad" }] }, { signal: run.context.signal }), /echo/);
});

test("echo text is admitted before output and all messages share the output budget", async () => {
  for (const limits of [{ maxWork: 0 }, { maxDecodedBytes: 0 }, { maxRetainedBytes: 0 }, { maxOutputBytes: 2 }]) {
    const run = await setup();
    await assert.rejects(run.invoke(["-echo", "before", "-s3", "-Title", "a.png"], { limits }), /budget|bytes/);
    assert.deepEqual(run.events, []);
    assert.equal(run.reads(), 0);
  }
  const run = await setup();
  await assert.rejects(run.invoke(["-echo", "before", "-echo2", "diagnostic", "a.png"], { limits: { maxOutputBytes: 21 } }), /budget|bytes/);
  assert.deepEqual(run.events, [["stdout", Buffer.from("before\n")]]);
  assert.equal(run.reads(), 0);
});

test("echo awaits each sink and stops on cancellation or a broken pipe", async () => {
  for (const stream of ["stdout", "stderr"] as const) {
    for (const mode of ["cancel", "pipe"] as const) {
      const run = await setup();
      const reason = mode === "pipe" ? new FsError("EPIPE", { syscall: "write" }) : new Error("cancel echo");
      let calls = 0;
      run.context[stream].write = async () => {
        calls++;
        await Promise.resolve();
        assert.equal(run.reads(), 0);
        if (mode === "cancel") run.controller.abort(reason);
        else throw reason;
      };
      await assert.rejects(run.invoke([stream === "stdout" ? "-echo" : "-echo2", "before", "-echo3", "after", "-Title=new", "a.png"]), error => error === reason);
      assert.equal(calls, 1);
      assert.equal(run.reads(), 0);
      assert.deepEqual(Buffer.from(await readFuseFile(run.fs, "/a.png")), png);
    }
  }
});
