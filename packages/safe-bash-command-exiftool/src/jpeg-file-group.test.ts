import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import type { ResourceLimits } from "./resources.js";
import recording from "./fixtures/jpeg-file-group.json" with { type: "json" };

async function run(args: readonly string[], limits: Partial<ResourceLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, hex] of Object.entries(recording.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand({ limits }).execute({ command: "exiftool", args,
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } catch (error) {
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    throw error;
  } finally {
    for (const [name, hex] of Object.entries(recording.files)) assert.deepEqual(await readFuseFile(fs, "/" + name), new Uint8Array(Buffer.from(hex, "hex")));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), Object.keys(recording.files));
    await fs.destroy();
  }
}

for (const row of recording.cases) test("JPEG family 1 matches recorded " + row.name, async () => {
  assert.deepEqual(await run(row.args), row.expected);
});

test("SDK and synchronous JPEG reads preserve File, JFIF and IFD0 groups", async () => {
  const { args } = createExiftoolArguments({ files: ["input.jpg"], format: "json", groupFamily: 1, duplicates: true,
    tags: Object.keys(recording.grouped).filter(key => key !== "SourceFile"),
  }, { signal: new AbortController().signal });
  const result = await run(args);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [recording.grouped]);
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => Buffer.from(recording.files["input.jpg"], "hex"))!), [recording.grouped]);
});

test("JPEG grouped reads retain resource limits before publishing output", async () => {
  const row = recording.cases[0]!;
  const size = Buffer.byteLength(row.expected.stdout);
  assert.deepEqual(await run(row.args, { maxOutputBytes: size }), row.expected);
  for (const limits of [{ maxOutputBytes: size - 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }, { maxDecodedBytes: 1 }]) {
    await assert.rejects(run(row.args, limits), /budget/);
  }
});
