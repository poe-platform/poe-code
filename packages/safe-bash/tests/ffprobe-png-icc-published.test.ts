import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-platform/safe-fs/core";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";
import cases from "../../mp4-ast/src/fixtures/png-icc.json" with { type: "json" };

for (const { name, inputHex, expected } of cases) {
  test(`bundled ffprobe reports PNG ICC ${name} and selected fields`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(inputHex, "hex");
    await writeFuseFile(fs, "/in.png", bytes);
    const command = createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192 } });
    for (const [selection, sideData] of [
      ["", expected], ["=side_data_type", [{ side_data_type: "ICC profile" }]], ["=size", [{ size: expected[0]!.size }]]
    ] as const) {
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "ffprobe", args: ["-v", "error", "-show_entries", `frame=width:frame_side_data${selection}`, "-of", "json", "/in.png"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(JSON.parse(stdout), { frames: [{ width: 2, side_data_list: sideData }] });
    }
  });
}

test("bundled ffprobe gives cICP priority over PNG ICC profiles", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bytes = Buffer.from(cases[0]!.inputHex, "hex");
  const cicp = Buffer.from("00000004634943500910000100000000", "hex");
  cicp.writeUInt32BE(crc32(cicp.subarray(4, -4)), cicp.length - 4);
  for (const at of [33, 45 + bytes.readUInt32BE(33)]) {
    await writeFuseFile(fs, "/in.png", Buffer.concat([bytes.subarray(0, at), cicp, bytes.subarray(at)]));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", args: ["-v", "error", "-show_entries", "frame=width:frame_side_data", "-of", "json", "/in.png"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(JSON.parse(stdout), { frames: [{ width: 2 }] });
  }
});
