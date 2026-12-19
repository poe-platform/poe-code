import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/mov-input-aliases.json" with { type: "json" };

// FFmpeg 5.1.4 fixtures: mono ALAC M4A and a 16x16 JPEG2000 MOV frame.
// Both names are MOV demuxer aliases, never explicit output muxer names.
for (const alias of ["m4a", "mj2"] as const) {
  test(`bundled FFmpeg accepts ${alias} only as an input format`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
    t.after(async () => { await shell.dispose(); await fs.destroy(); });
    const input = Buffer.from(fixture[alias], "hex");
    await writeFuseFile(fs, "/in", input);

    for (const existing of [false, true]) {
      if (existing) await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
      const result = await shell.exec(`ffmpeg -v error -y -i /in -c copy -f ${alias} /out`);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(`Requested output format '${alias}' is not known`), result.stderr);
      if (existing) assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), "KEEP");
      else await assert.rejects(statFusePath(fs, "/out"), { code: "ENOENT" });
    }

    const decode = alias === "m4a" ? "-c:a pcm_s16le -f s16le" : "-pix_fmt rgb24 -f rawvideo";
    for (const forced of [false, true]) {
      const result = await shell.exec(`ffmpeg -v error ${forced ? `-f ${alias}` : ""} -i /in ${decode} /${forced ? "forced" : "auto"}.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const decoded = Buffer.from(await readFuseFile(fs, "/auto.raw"));
    assert.equal(decoded.length, alias === "m4a" ? 64 * 2 : 16 * 16 * 3);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/forced.raw")), decoded);

    const outputs = alias === "m4a"
      ? [["", "/copy.m4a"], ["-f ipod", "/ipod"], ["-f mov", "/mov"]]
      : [["-f mov", "/mov"]];
    for (const [format, target] of outputs) {
      const copied = await shell.exec(`ffmpeg -v error -i /in -c copy ${format} ${target}`);
      assert.equal(copied.exitCode, 0, copied.stderr);
      const result = await shell.exec(`ffmpeg -v error -i ${target} ${decode} ${target}.raw`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `${target}.raw`)), decoded);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  });
}
