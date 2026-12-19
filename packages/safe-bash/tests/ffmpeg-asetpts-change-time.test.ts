import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

for (const [name, filter] of [
  ["retains the shifted first frame time", "asetpts='eq(T_CHANGE,0.002)',aselect='eq(pts,1)'"],
  ["resets after accepting the same expression", "asendcmd=c='0.005 asetpts@clock expr T_CHANGE/TB',asetpts@clock=T_CHANGE/TB,aselect='eq(pts,if(lt(n,3),16,40))'"],
  ["preserves state after rejecting an expression", "asendcmd=c='0.005 asetpts@clock expr invalid',asetpts@clock=T_CHANGE/TB,aselect='eq(pts,16)'"],
  ["uses the first frame after a command between frames", "asendcmd=c='0.0045 asetpts@clock expr T_CHANGE/0.005',asetpts@clock='eq(T_CHANGE,0.002)',aselect='eq(pts,1)'"],
]) {
  test(`bundled asetpts ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.alloc(160);
    for (let i = 0; i < 80; i++) input.writeInt16LE(100 + 17 * i, i * 2);
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
        "-af", `asetnsamples=n=8:p=0,asetpts=PTS+16,${filter}`, "-f", "s16le", "/out"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), input);
  });
}
