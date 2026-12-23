import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import reference from "./fixtures/fix-base.json" with { type: "json" };

const files = new Map(Object.entries(reference.files).map(([name, hex]) => [name, Buffer.from(hex, "hex")]));
async function run(args: readonly string[], options?: ExiftoolCommandOptions) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, "/" + name, bytes);
  let stdout = "", stderr = "";
  try {
    const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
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
    for (const [name, bytes] of files) assert.deepEqual(Buffer.from(await readFuseFile(fs, "/" + name)), bytes);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...files.keys()].sort());
    await fs.destroy();
  }
}

for (const { name, args, ...expected } of reference.cases) {
  test(`${name} matches recorded ExifTool 13.59 without MakerNotes`, async () => {
    assert.deepEqual(await run(args), expected);
    assert.equal(evalSyncExiftool(undefined, args, file => files.get(file)), expected.stdout);
  });
}

test("base repair options never enable or clear explicit force-print", async () => {
  for (const option of ["-F", "-F0", "-fixBase", "-FIXBASE"]) {
    for (const force of ["-f", "-forcePrint"]) {
      for (const flags of [[force, option], [option, force]]) {
        assert.deepEqual(await run([...flags, "-s3", "-LensModel", "image.jpg"]), { exitCode: 0, stdout: "-\n", stderr: "" });
      }
    }
  }
});

test("base repair retains input, work, memory and output admission", async () => {
  for (const flag of ["-F", "-F0", "-fixBase"]) {
    const args = [flag, "-s3", "-ISO", "image.jpg"];
    for (const limits of [{ maxInputBytes: 1 }, { maxDecodedBytes: 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 3 }]) {
      await assert.rejects(run(args, { limits }), /(?:budget|bytes) exceeded/);
    }
    assert.deepEqual(await run(args, { limits: { maxOutputBytes: 4 } }), { exitCode: 0, stdout: "100\n", stderr: "" });
  }
});

test("SDK exposes the admitted base repair forms independently of missing tags", async () => {
  for (const fixBase of [true, 0] as const) {
    const { args } = createExiftoolArguments({ files: ["image.jpg"], fixBase, tags: ["LensModel"], style: "values" }, { signal: new AbortController().signal });
    assert.deepEqual(await run(args), { exitCode: 0, stdout: "", stderr: "" });
  }
});
