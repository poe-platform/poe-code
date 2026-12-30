import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import recordings from "./fixtures/png-duplicate-title.json" with { type: "json" };

const signal = new AbortController().signal;

async function invoke(input: Uint8Array, args: readonly string[], options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.png", input);
  let stdout = "", stderr = "", retained = 0;
  try {
    const result = await createExiftoolCommand(options).execute({
      command: "exiftool", args, fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally {
    assert.equal(retained, 0);
    assert.deepEqual(await readFuseFile(fs, "/in.png"), new Uint8Array(input));
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
}

// Independent Python struct/zlib PNGs and recorded ExifTool 13.59 output.
for (const fixture of recordings.fixtures) {
  for (const query of recordings.queries) {
    test(`PNG duplicate Title ${fixture.name}: ${query.args.join(" ")}`, async () => {
      const input = Buffer.from(fixture.input, "base64");
      const original = Buffer.from(input);
      const stdout = query.stdout[fixture.name.endsWith("forward") ? "forward" : "reverse"];
      const expected = { stdout, stderr: query.stderr, exitCode: query.exitCode };
      assert.deepEqual(await invoke(input, query.args), expected);
      assert.equal(evalSyncExiftool(undefined, query.args, path => path === "in.png" ? input : undefined), stdout);
      if (query.args.includes("-G1") && !query.args.includes("--duplicates")) {
        const carrier = createExiftoolArguments({
          files: ["in.png"], tags: ["Title"], format: "json", groupFamily: 1,
          duplicates: query.args.includes("-a"), numeric: query.args.includes("-n"),
        }, { signal });
        assert.deepEqual(await invoke(input, carrier.args), expected);
        assert.equal(evalSyncExiftool(undefined, carrier.args, path => path === "in.png" ? input : undefined), stdout);
      }
      assert.deepEqual(input, original);
    });
  }
}

test("PNG grouped Title selection retains resource limits and releases memory", async () => {
  const input = Buffer.from(recordings.fixtures[0]!.input, "base64");
  const query = recordings.queries.find(query => query.args.includes("-G1"))!;
  await invoke(input, query.args, { limits: { maxOutputBytes: Buffer.byteLength(query.stdout.forward) } });
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 },
    { maxOutputBytes: Buffer.byteLength(query.stdout.forward) - 1 }]) {
    await assert.rejects(invoke(input, query.args, { limits }), /budget|output bytes exceeded/);
  }
});
