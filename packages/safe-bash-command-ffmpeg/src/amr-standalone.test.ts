import { executeWithVolume } from "./test-filesystem.test.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { allMediaAsts } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

for (const band of ["nb", "wb"]) {
  const input = readFileSync(new URL(`./fixtures/mp4-ast/amr-copy-${band}.amr`, import.meta.url));
  const reference = readFileSync(new URL(`./fixtures/mp4-ast/amr-${band}.s16`, import.meta.url));
  for (const route of ["wav", "s16le", "filter", "copy", "no-data-copy", "truncated"]) {
    it(`converts standalone AMR-${band} through async and sync commands: ${route}`, async () => {
      const copy = route === "copy" || route === "no-data-copy";
      const bytes = route === "no-data-copy"
        ? Buffer.concat([Buffer.from(band === "nb" ? "#!AMR\n" : "#!AMR-WB\n"), Buffer.from([0x7c])]) : input;
      const volume = Volume.fromJSON({ "/input.amr": route === "truncated" ? bytes.subarray(0, -1) : bytes, "/output": "KEEP" });
      const args = ["-y", "-v", "error", ...(route === "filter" ? ["-f", "amr"] : []), "-i", "/input.amr",
        ...(route === "filter" ? ["-af", "anull"] : []), "-c:a", copy ? "copy" : "pcm_s16le",
        "-f", copy ? "amr" : route === "wav" ? "wav" : "s16le", "/output"];
      let stderr = "";
      const result = await executeWithVolume(createFfmpegCommand(), {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      } as never, volume);
      assert.equal(result.exitCode, route === "truncated" ? 1 : 0, stderr);
      const output = volume.readFileSync("/output") as Buffer;
      volume.writeFileSync("/output", "KEEP");
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), route === "truncated" || route === "filter" ? undefined : "");
      assert.deepEqual(volume.readFileSync("/output"), route === "filter" ? Buffer.from("KEEP") : output);
      if (route === "truncated") {
        assert.match(stderr, /Truncated AMR frame/);
        assert.equal(output.toString(), "KEEP");
      } else if (copy) {
        assert.deepEqual(output, bytes);
      } else {
        let pcm = output;
        if (route === "wav") {
          const plugins = allMediaAsts();
          const doc = plugins.find(plugin => plugin.id === "wav")!.parse(output);
          assert.equal(doc.tracks[0]!.decodedAudio!.sampleRate, band === "nb" ? 8000 : 16000);
          assert.equal(doc.tracks[0]!.decodedAudio!.channels, 1);
          pcm = Buffer.from(plugins.find(plugin => plugin.id === "s16le")!.serialize(doc));
        }
        assert.equal(pcm.length, reference.length);
        for (let offset = 0; offset < pcm.length; offset += 2) {
          assert.ok(Math.abs(pcm.readInt16LE(offset) - reference.readInt16LE(offset)) <= 2, `sample ${offset / 2}`);
        }
      }
    });
  }
}
