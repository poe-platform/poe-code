import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createColumnCommand, type ColumnCommandsOptions } from "./index.js";

async function run(input: string, args: readonly string[] = [], options: ColumnCommandsOptions = {}, file = false) {
  const fs = createMemoryFuseFileSystem();
  const chunks: string[] = [];
  let stderr = "";
  try {
    if (file) await writeFuseFile(fs, "/input", new TextEncoder().encode(input));
    const result = await createColumnCommand(options).execute({
      command: "column", args: file ? [...args, "/input"] : args, cwd: "/", env: {}, fs,
      stdin: toByteSource(file ? "" : input), signal: new AbortController().signal,
      stdout: { async write(bytes) { chunks.push(Buffer.from(bytes).toString()); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    return { ...result, chunks, stderr };
  } finally { await fs.destroy(); }
}

for (const [args, chunks] of [
  [["-c", "24"], ["alpha", "\t", "dddd", "\n", "cc", "\t", "e", "\n"]],
  [["-x", "-c", "24"], ["alpha", "\t", "cc", "\t", "dddd", "\n", "e", "\n"]],
  [["-L", "-c", "24"], ["alpha", "\t", "cc", "\t", "e", "\n", "\t", "dddd", "\n"]],
  [["-x", "-L", "-c", "24"], ["alpha", "\t", "\t", "cc", "\n", "dddd", "\t", "e", "\n"]],
] as const) {
  test(`list layout retains fill order, empty entries and writes: ${args.join(" ")}`, async () => {
    for (const file of [false, true]) {
      assert.deepEqual(await run("alpha\n\ncc\ndddd\ne\n", args, {}, file), { exitCode: 0, chunks, stderr: "" });
    }
  });
}

test("list storage keeps the existing retention and cell thresholds", async () => {
  for (const [limits, label] of [
    [{ maxRetainedBytes: 175 }, "retention"],
    [{ maxCells: 1 }, "cells"],
    [{ maxRows: 1 }, "rows"],
  ] as const) {
    assert.deepEqual(await run("a\nbb\n", [], { limits }), {
      exitCode: 1, chunks: [], stderr: `column: EFBIG: column ${label} limit exceeded\n`,
    });
  }
  assert.deepEqual(await run("a\nbb\n", [], { limits: { maxRetainedBytes: 176, maxCells: 2, maxRows: 2 } }), {
    exitCode: 0, chunks: ["a", "\t", "bb", "\n"], stderr: "",
  });
});

test("list work and output limits retain the exact admitted fragments", async () => {
  for (const [maxSteps, chunks] of [[13, []], [14, ["a"]], [16, ["a", "\t"]], [18, ["a", "\t", "bb"]]] as const) {
    assert.deepEqual(await run("a\nbb\n", [], { limits: { maxSteps } }), {
      exitCode: 1, chunks, stderr: "column: EFBIG: column work limit exceeded\n",
    });
  }
  for (const [maxOutputBytes, chunks, label] of [[1, ["a"], "output padding"], [2, ["a", "\t"], "output"], [4, ["a", "\t", "bb"], "output"]] as const) {
    assert.deepEqual(await run("a\nbb\n", [], { limits: { maxOutputBytes } }), {
      exitCode: 1, chunks, stderr: `column: EFBIG: column ${label} limit exceeded\n`,
    });
  }
  assert.deepEqual(await run("a\nbb\n", [], { limits: { maxSteps: 19, maxOutputBytes: 5 } }), {
    exitCode: 0, chunks: ["a", "\t", "bb", "\n"], stderr: "",
  });
});

for (const cancel of [false, true]) {
  test(`list output stops after a blocked first fragment (cancel=${cancel})`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const reason = new FsError("EPIPE", { message: "list destination closed" });
    const saved: Uint8Array[] = [];
    let stderr = "", retired = false;
    const context: CommandContext = {
      command: "column", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield new TextEncoder().encode("a\nbb\n"); }
        finally { retired = true; }
      } },
      stdout: { async write(bytes) {
        assert.equal(retired, true);
        assert.equal(saved.length, 0);
        saved.push(bytes);
        await new Promise<void>(resolve => setImmediate(resolve));
        if (cancel) controller.abort(reason);
        throw reason;
      } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    };
    try {
      if (cancel) await assert.rejects(async () => createColumnCommand().execute(context), error => error === reason);
      else {
        assert.equal((await createColumnCommand().execute(context)).exitCode, 1);
        assert.equal(stderr, "column: EPIPE: list destination closed\n");
      }
      assert.deepEqual(saved.map(bytes => Buffer.from(bytes).toString()), ["a"]);
    } finally { await fs.destroy(); }
  });
}
