import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const directory = new URL("../", import.meta.url);

it("loads each Bun runtime only when its codec is used, synchronously", () => {
  const result = execFileSync("bun", ["--eval", `
    import assert from "node:assert/strict";
    import * as codecs from "@poe-code/media-codecs";
    const loaded = () => Object.keys(require.cache).filter(path =>
      path.endsWith("/runtime.js") || path.endsWith("/x264-encoder.js"));
    assert.equal(loaded().length, 0);
    assert.throws(() => [...codecs.encodeH264Preset([], 16, 16, 24, 1, "bogus")], /invalid preset/);
    assert.equal(loaded().length, 0);
    assert.ok(codecs.encodeAudio("mp3", 8000, [new Float32Array(160)]).packets.length);
    assert.equal(loaded().length, 1);
    assert.ok(loaded()[0].endsWith("/runtime.js"));
    const frames = [{ y: new Uint8Array(256), u: new Uint8Array(64), v: new Uint8Array(64), pts: 0, keyframe: true }];
    const iterator = codecs.encodeH264Preset(frames, 16, 16, 24, 1, "ultrafast");
    assert.equal(loaded().length, 1);
    assert.ok(iterator.next().value.data.length);
    iterator.return();
    assert.equal(loaded().length, 2);
    console.log("ok");
  `], { cwd: directory, encoding: "utf8", env: { ...process.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" } });
  assert.equal(result.trim(), "ok");
});

it("ships generated JavaScript marked for Bun without duplicating the runtimes", () => {
  for (const name of ["runtime", "x264-encoder"]) {
    assert.ok(readFileSync(new URL(`../dist/vendor/${name}.js`, import.meta.url), "utf8").startsWith("// @bun\n"));
  }
  for (const entry of ["index.js", "index.bun.js"]) {
    assert.ok(readFileSync(new URL(`../dist/${entry}`, import.meta.url)).length < 30000);
  }
});

it("preserves portable and Bun output, validation errors, and iterator cleanup", () => {
  const source = `
    import assert from "node:assert/strict";
    import { createHash } from "node:crypto";
    import { readFileSync } from "node:fs";
    import * as codecs from "@poe-code/media-codecs";
    const hash = data => createHash("sha256").update(data).digest("hex");
    const errors = [];
    for (const run of [
      () => codecs.encodeAudio("mp3", 12345, [new Float32Array(160)]),
      () => codecs.encodeAudio("mp3", 8000, [Float32Array.of(NaN)]),
      () => [...codecs.decodeAudio("MP3", [{data: Uint8Array.of(255), pts: 0, dts: 0, duration: 1152}])],
      () => [...codecs.encodeH264Preset([], 16, 16, 24, 1, "bogus")]
    ]) {
      assert.throws(() => { try { run(); } catch (error) { errors.push(error.message); throw error; } });
    }
    const audio = codecs.encodeAudio("mp3", 8000, [new Float32Array(160)]);
    const packet = readFileSync("tests/fixtures/cbr.mp3").subarray(74, 458);
    const decode = () => codecs.decodeAudio("MP3", [{data: packet, pts: 0, dts: 0, duration: 1152}]);
    const early = decode();
    assert.equal(early.next().done, false);
    early.return();
    const decoded = [...decode()];
    const frames = [{ y: new Uint8Array(256), u: new Uint8Array(64), v: new Uint8Array(64), pts: 0, keyframe: true }];
    const encode = () => codecs.encodeH264Preset(frames, 16, 16, 24, 1, "ultrafast");
    const iterator = encode();
    assert.equal(iterator.next().done, false);
    iterator.return();
    console.log(JSON.stringify({
      audio: audio.packets.map(hash),
      decoded: decoded.map(frame => [frame.sampleRate, frame.pts, ...frame.channelData.map(data => hash(new Uint8Array(data.buffer)))]),
      video: [...encode()].map(packet => [hash(packet.data), packet.pts, packet.dts, packet.keyframe]), errors
    }));
  `;
  const options = { cwd: directory, encoding: "utf8" as const };
  const portable = execFileSync(process.execPath, ["--input-type=module", "--eval", source], options);
  const bun = execFileSync("bun", ["--eval", source], options);
  assert.deepEqual(JSON.parse(bun), JSON.parse(portable));
});

it("includes both synchronous runtimes in a Bun bundle", () => {
  const result = execFileSync("bun", ["--eval", `
    import assert from "node:assert/strict";
    const built = await Bun.build({entrypoints: [new URL(import.meta.resolve("@poe-code/media-codecs")).pathname], target: "bun", write: false, minify: true});
    assert.ok(built.success, String(built.logs));
    const codecs = await import("data:text/javascript;base64," + Buffer.from(await built.outputs[0].text()).toString("base64"));
    assert.ok(codecs.encodeAudio("mp3", 8000, [new Float32Array(160)]).packets.length);
    const frames = [{y: new Uint8Array(256), u: new Uint8Array(64), v: new Uint8Array(64), pts: 0, keyframe: true}];
    assert.equal([...codecs.encodeH264Preset(frames, 16, 16, 24, 1, "ultrafast")].length, 1);
    console.log("ok");
  `], { cwd: directory, encoding: "utf8" });
  assert.equal(result.trim(), "ok");
});
