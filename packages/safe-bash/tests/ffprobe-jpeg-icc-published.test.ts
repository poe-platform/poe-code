import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "../../safe-bash-command-ffprobe/src/fixtures/jpeg-icc.json" with { type: "json" };

for (const { name, jpeg, expected } of cases) {
  test(`bundled ffprobe reports JPEG ${name} ICC size and selected fields`, async t => {
    const bytes = Buffer.from(jpeg, "base64");
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.jpg", bytes);
    for (const fields of ["frame=width,height:frame_side_data", "frame=width:frame_side_data=side_data_type"]) {
      let stdout = "", stderr = "";
      const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } }).execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", fields, "-of", "json", "/in.jpg"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(JSON.parse(stdout), { frames: [fields.includes("height") ? expected : {
        width: 16, side_data_list: [{ side_data_type: "ICC profile" }]
      }] });
    }
  });
}
