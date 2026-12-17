import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createTacCommand } from "./index.js";

test("tac regex charges an ASCII prefix once before multibyte indexing", async () => {
  const input = new TextEncoder().encode("a".repeat(16383) + "é文💜b\nc");
  let stdout = "", stderr = "";
  const result = await createTacCommand({ limits: { maxSteps: 18000 } }).execute({
    command: "tac", args: ["-r"], cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: (async function* () {
      for (let offset = 0; offset < input.length; offset += 509) yield input.subarray(offset, offset + 509);
    })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, {
    exitCode: 1, stdout: "c", stderr: "tac: EFBIG: regex work limit exceeded\n",
  });
});

for (const locale of ["C", "C.UTF-8"]) {
  test(`tac regex keeps 8 KiB ASCII in memory in ${locale}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const opened = t.mock.fn(fs.createAnonymous!.bind(fs));
    fs.createAnonymous = opened;
    const reads = t.mock.method(fs, "read");
    const writes = t.mock.fn(fs.write!.bind(fs));
    fs.write = writes;
    let retained = 0, stdout = "", stderr = "";
    const result = await createTacCommand().execute({
      command: "tac", args: ["-r"], cwd: "/", env: { LC_ALL: locale }, fs,
      stdin: toByteSource("a\nb\n".repeat(2048)), signal: new AbortController().signal,
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "b\na\n".repeat(2048), stderr: "" });
    assert.equal(retained, 0);
    assert.equal(opened.mock.callCount(), 0);
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(writes.mock.callCount(), 0);
  });
}

for (const position of [2047, 2048, 2049, 16375, 16376, 16377]) {
  for (const before of [false, true]) {
    test(`tac regex separator crosses symbol/page/chunk boundary ${position}, before=${before}`, async () => {
      const left = "a".repeat(position);
      const input = new TextEncoder().encode(left + "é😀tail");
      const args = createCommandArguments(["-r", ...(before ? ["-b"] : []), "-s", "é😀"]);
      const output: Uint8Array[] = [];
      let stderr = "";
      const result = await createTacCommand().execute({
        command: "tac", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C.UTF-8" },
        fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
        stdin: (async function* () {
          yield input.subarray(0, position + 1);
          yield input.subarray(position + 1, position + 4);
          yield input.subarray(position + 4);
        })(),
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual(result, { exitCode: 0 }, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.concat(output), Buffer.from(before ? "é😀tail" + left : "tail" + left + "é😀"));
    });
  }
}

for (const outcome of ["cancel", "memory", "scratch", "step"] as const) {
  test(`tac regex releases accounting after ${outcome} failure`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("stop regex indexing");
    let retained = 0, stdout = "", stderr = "";
    const write = fs.write!.bind(fs);
    fs.write = async (...args) => {
      if (outcome === "scratch") throw new FsError("ENOSPC");
      return write(...args);
    };
    const running = createTacCommand({ limits: outcome === "step" ? { maxSteps: 100 } : {} }).execute({
      command: "tac", args: ["-r"], cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
      stdin: toByteSource("é😀\n".repeat(5000)), signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        // The sparse index/cache is admitted after the input has been consumed.
        if (retained + bytes > 40000) {
          if (outcome === "cancel") controller.abort(reason);
          if (outcome === "memory") throw new FsError("ENOMEM");
        }
        retained += bytes;
        return () => { retained -= bytes; };
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    if (outcome === "cancel") await assert.rejects(Promise.resolve(running), error => error === reason);
    else {
      assert.deepEqual(await running, { exitCode: 1 });
      assert.match(stderr, outcome === "memory" ? /ENOMEM/ : outcome === "scratch" ? /ENOSPC/ : /step limit exceeded/);
    }
    assert.equal(stdout, "");
    assert.equal(retained, 0);
  });
}
