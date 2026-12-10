import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/matroska-copy.json", import.meta.url), "utf8"));

for (const [index, item] of cases.entries()) {
  test(`Wasm Matroska stream copy preserves packet timing and codec configuration ${index}`, async () => {
    const input = Buffer.from(item.input, "base64");
    const shell = new RustWasmBash({cwd: "/", forceNative: true, files: {"/input.webm": input}});
    try {
      for (const check of item.checks ?? []) {
        const result = await shell.exec(check.command);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stdout, check.stdout, check.command);
      }
      for (const seek of ["", "-ss 0"]) {
        const execute = async script => {
          const result = await shell.exec(script);
          assert.equal(result.exitCode, 0, result.stderr);
          return result.stdout;
        };
        await execute(`ffmpeg -y ${seek} -i /input.webm -t 1 -c copy /output.webm`);
        if (item.timestamps) {
          const output = await execute("ffprobe -v error -select_streams v:0 -show_packets -show_entries packet=pts -of csv=p=0 /output.webm");
          const times = output.trim().split("\n").map(Number);
          // A muxer may shift the complete timeline to zero; relative packet
          // times must retain both fractional cadence and gaps.
          assert.deepEqual(times.map(t => t - times[0]), item.timestamps.map(t => t - item.timestamps[0]));
          if (index === 0 || item.source) {
            await execute(`ffmpeg -y ${seek} -i /input.webm -t 0.5 -map 0:v -c copy /cut.webm`);
            const cut = await execute("ffprobe -v error -select_streams v:0 -show_packets -show_entries packet=pts -of csv=p=0 /cut.webm");
            assert.equal(cut.trim().split("\n").length, 6, "the cut endpoint must exclude the next frame");
          }
        }
        if (item.head) {
          const head = Buffer.from(item.head, "hex");
          assert.notEqual(Buffer.from(await readFuseFile(shell.fs, "/output.webm")).indexOf(head), -1);
          await execute(`ffmpeg -y ${seek} -i /input.webm -t 0.1 -c copy /output.mp4`);
          await execute("ffmpeg -y -i /output.mp4 -c copy /roundtrip.webm");
          assert.notEqual(Buffer.from(await readFuseFile(shell.fs, "/roundtrip.webm")).indexOf(head), -1);
        }
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/input.webm")), input);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
