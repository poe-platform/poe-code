import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import fixture from "./fixtures/file-type-extension.json" with { type: "json" };
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;

for (const entry of fixture.cases) {
  test(`FileTypeExtension matches ${fixture.reference}: ${entry.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const file = entry.args.at(-1)!;
    const input = new Uint8Array(Buffer.from(fixture.files[file as keyof typeof fixture.files], "hex"));
    try {
      await writeFuseFile(fs, "/" + file, input);
      let stdout = "", stderr = "", retained = 0;
      const result = await createExiftoolCommand({ limits: {} }).execute({
        command: "exiftool", args: entry.args, fs, cwd: "/", env: {}, signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
      });
      assert.equal(retained, 0);
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: entry.exitCode, stdout: entry.stdout, stderr: entry.stderr,
      });
      assert.equal(evalSyncExiftool(undefined, entry.args, () => input), entry.stdout);
      assert.deepEqual(await readFuseFile(fs, "/" + file), input);
    } finally { await fs.destroy(); }
  });
}

test("FileTypeExtension SDK selection preserves dimensions and per-tag conversion", () => {
  for (const [file, hex] of Object.entries(fixture.files)) {
    const input = new Uint8Array(Buffer.from(hex, "hex"));
    const original = input.slice();
    const png = file.endsWith(".png");
    for (const numeric of [false, true]) {
      const { args } = createExiftoolArguments({ files: [file], format: "json", numeric,
        tags: ["File:FileTypeExtension#", "ImageWidth", "ImageHeight"],
      }, { signal });
      assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => input)!), [{
        SourceFile: file, FileTypeExtension: png ? "PNG" : "JPG",
        ImageWidth: png ? 5 : 8, ImageHeight: png ? 3 : 8,
      }]);
    }
    assert.deepEqual(input, original);
  }
});

test("FileTypeExtension reads preserve work, memory, output and cancellation checks", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [file, hex] of Object.entries(fixture.files)) {
      const input = new Uint8Array(Buffer.from(hex, "hex"));
      await writeFuseFile(fs, "/" + file, input);
      const reason = new Error("cancel extension read");
      for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }, {}]) {
        const cancelled = Object.keys(limits).length === 0;
        let retained = 0;
        await assert.rejects(async () => createExiftoolCommand({ limits }).execute({
          command: "exiftool", args: ["-j", "-n", "-FileTypeExtension", file],
          fs, cwd: "/", env: {}, signal: cancelled ? AbortSignal.abort(reason) : signal,
          stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("failure must precede output"); } },
          stderr: { async write() { assert.fail("failure must propagate"); } },
          memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
        }), error => cancelled ? error === reason : error instanceof RangeError && String(error).includes("exceeded"));
        assert.equal(retained, 0);
      }
      assert.deepEqual(await readFuseFile(fs, "/" + file), input);
    }
  } finally { await fs.destroy(); }
});
