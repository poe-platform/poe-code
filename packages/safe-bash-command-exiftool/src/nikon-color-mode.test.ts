import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import cases from "./fixtures/nikon-color-mode.json" with { type: "json" };
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectExif } from "./jpeg-exif.js";
import { Resources, ResourceLimitError } from "./resources.js";

const signal = new AbortController().signal;

// Exact inputs and compact results recorded with ExifTool 13.59.
for (const recorded of cases) {
  test(recorded.name, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [name, hex] of Object.entries(recorded.files)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args: recorded.args,
        fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, recorded.exitCode);
      assert.equal(stderr, recorded.stderr);
      if (recorded.args.includes("-j")) assert.deepEqual(JSON.parse(stdout), JSON.parse(recorded.stdout));
      else assert.equal(stdout, recorded.stdout);
      assert.equal(evalSyncExiftool(undefined, recorded.args, () => Buffer.from(recorded.files["input.jpg"], "hex")), recorded.stdout);
      for (const [name, hex] of Object.entries(recorded.files)) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), hex);
    } finally { await fs.destroy(); }
  });
}

test("Nikon ColorMode preserves raw selectors and unrelated values", () => {
  const input = Buffer.from(cases[0]!.files["input.jpg"], "hex");
  assert.equal(evalSyncExiftool(input, ["-s3", "-Nikon:ColorMode", "-Nikon:ColorMode#", "-"]), "Color\nCOLOR\n");
  input.write("OTHER", input.indexOf("COLOR\0"), "ascii");
  assert.equal(evalSyncExiftool(input, ["-s3", "-ColorMode", "-"]), "OTHER\n");
});

for (const limit of ["maxWork", "maxRetainedBytes", "maxDecodedBytes"] as const) {
  test(`Nikon MakerNotes admit ${limit} before delivering metadata`, () => {
    const input = Buffer.from(cases[0]!.files["input.jpg"], "hex");
    let count = 0;
    assert.throws(() => inspectExif(input.subarray(12, 4 + input.readUInt16BE(4)), new Resources({ signal, [limit]: 0 }), () => count++), ResourceLimitError);
    assert.equal(count, 0);
  });
}

test("Nikon ColorMode skips pixel data and admits output before writing", async t => {
  const fs = createMemoryFuseFileSystem();
  try {
    const original = Buffer.from(cases[0]!.files["input.jpg"], "hex");
    const scanStart = original.indexOf(Buffer.from("ffda", "hex"));
    const scanEnd = scanStart + 2 + original.readUInt16BE(scanStart + 2);
    const input = Buffer.concat([original.subarray(0, scanEnd), Buffer.alloc(1024 * 1024, 1), Buffer.from([255, 217])]);
    await writeFuseFile(fs, "/input.jpg", input);
    const read = t.mock.method(fs, "read");
    for (const maxOutputBytes of [4096, 1]) {
      let stdout = "";
      const invocation = createExiftoolCommand({ limits: { maxOutputBytes } }).execute({ command: "exiftool",
        args: ["-j", "-ColorMode", "/input.jpg"], fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write() {} },
      });
      if (maxOutputBytes === 1) {
        await assert.rejects(async () => await invocation, /output.*exceeded/i);
        assert.equal(stdout, "");
      } else {
        assert.equal((await invocation).exitCode, 0);
        assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "/input.jpg", ColorMode: "Color" }]);
      }
    }
    assert.ok(read.mock.calls.length > 0);
    for (const call of read.mock.calls) {
      const offset = Number(call.arguments[2]), size = call.arguments[3];
      assert.ok(offset + size <= scanEnd || offset >= input.length - 2, `unexpected scan read at ${offset} (${size} bytes)`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/input.jpg")), input);
  } finally { await fs.destroy(); }
});
