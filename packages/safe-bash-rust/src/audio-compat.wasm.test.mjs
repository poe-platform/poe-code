import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

const fixture = name => readFileSync(new URL(`../tests/fixtures/audio-compat/${name}`, import.meta.url));

test("Wasm decodes FLAC and HE-AAC and mixes unequal inputs without a companion", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true, files: {
    "/tone.flac": fixture("tone.flac"), "/he.aac": fixture("he.aac"),
    "/short.wav": fixture("short.wav"), "/long.wav": fixture("long.wav"),
  }});
  try {
    for (const [name, expected] of [["tone.flac", "tone.f32"], ["he.aac", "he.f32"]]) {
      const result = await shell.exec(`ffmpeg -y -i /${name} -f f32le /output`);
      assert.equal(result.exitCode, 0, result.stderr);
      const pcm = Buffer.from(await readFuseFile(shell.fs, "/output"));
      const reference = fixture(expected);
      assert.equal(pcm.length, reference.length);
      for (let i=0; i<pcm.length; i+=4) {
        assert.ok(Math.abs(pcm.readFloatLE(i)-reference.readFloatLE(i))<0.00003);
      }
    }
    const result = await shell.exec("ffmpeg -y -i /short.wav -i /long.wav -filter_complex amix=dropout_transition=0 -f f32le /output");
    assert.equal(result.exitCode, 0, result.stderr);
    const pcm = Buffer.from(await readFuseFile(shell.fs, "/output"));
    assert.equal(pcm.length, 4400*4);
    assert.equal(pcm.readFloatLE(0), 0.375);
    assert.equal(pcm.readFloatLE(1200*4), 0.5);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
