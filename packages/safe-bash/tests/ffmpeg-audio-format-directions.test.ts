import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-audio-format-directions.json" with { type: "json" };

for (const [input, output, extension] of [["aac", "adts", "aac"], ["loas", "latm", "latm"]] as const) {
  test(`bundled FFmpeg distinguishes ${input} input from ${output} output`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const bytes = Buffer.from(fixture[input], "hex");
    await writeFuseFile(fs, "/in", bytes);

    const copy = await shell.exec(`ffmpeg -v error -y -f ${input} -i /in -c copy -f ${output} /out`);
    assert.equal(copy.exitCode, 0, copy.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), bytes);

    const wrongInput = await shell.exec(`ffmpeg -v error -y -f ${output} -i /in -c copy -f ${output} /invalid-input`);
    assert.notEqual(wrongInput.exitCode, 0);
    assert.ok(wrongInput.stderr.includes(`Unknown input format: '${output}'`), wrongInput.stderr);
    await assert.rejects(readFuseFile(fs, "/invalid-input"));

    const wrongOutput = await shell.exec(`ffmpeg -v error -y -f ${input} -i /in -c copy -f ${input} /invalid-output`);
    assert.notEqual(wrongOutput.exitCode, 0);
    assert.ok(wrongOutput.stderr.includes(`Requested output format '${input}' is not known`), wrongOutput.stderr);
    await assert.rejects(readFuseFile(fs, "/invalid-output"));

    const inferred = await shell.exec(`ffmpeg -v error -y -f ${input} -i /in -c copy /out.${extension}`);
    assert.equal(inferred.exitCode, 0, inferred.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, `/out.${extension}`)), bytes);
  });
}

test("bundled FFmpeg lists AAC and LOAS formats in their supported directions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("ffmpeg -hide_banner -formats");
  assert.equal(result.exitCode, 0, result.stderr);
  for (const [name, flags] of [["aac", "D "], ["adts", " E"], ["loas", "D "], ["latm", " E"]]) {
    const row = result.stdout.split("\n").find(line => line.slice(4).trimStart().startsWith(`${name} `));
    assert.ok(row, `Missing format ${name}`);
    assert.equal(row.slice(1, 3), flags, row);
  }
});
