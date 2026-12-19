import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import { readExrHeader } from "../src/image-ast.js";
import cases from "./fixtures/ffprobe-exr-aspect-ratio.json" with { type: "json" };

for (const { name, args, inputHex, expected } of cases) {
  test(`bundled ffprobe preserves EXR aspect ratios for ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.exr", Buffer.from(inputHex, "hex"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), expected);
  });
}

test("bundled image headers retain the EXR pixel aspect ratio", () => {
  assert.equal(readExrHeader(Buffer.from(cases[1]!.inputHex, "hex")).pixelAspectRatio, 1.5);
});
