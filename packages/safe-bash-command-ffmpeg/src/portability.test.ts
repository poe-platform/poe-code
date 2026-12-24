import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

test("ffmpeg bundles for Workers with one image codec implementation", async () => {
  const result = await build({
    entryPoints: [new URL("./index.ts", import.meta.url).pathname],
    conditions: ["workerd", "browser"],
    bundle: true, minify: true, platform: "browser", format: "esm", target: "es2022", write: false,
    external: ["safe-bash-contracts", "safe-bash-contracts/*", "*.wasm"],
    metafile: true, logLevel: "silent"
  });
  const text = result.outputFiles[0]!.text;
  assert.ok(!text.includes('"node:'));
  // Count emitted implementations; the portable entry is a zero-byte re-export.
  const imageInputs = Object.keys(result.metafile.inputs).filter(path => path.includes("/image-ast/"));
  assert.ok(imageInputs.some(path => path.endsWith("/dist/portable.js")));
  const imageImplementations = Object.values(result.metafile.outputs)
    .flatMap(output => Object.entries(output.inputs))
    .filter(([path, input]) => path.includes("/image-ast/dist/") && input.bytesInOutput > 0);
  assert.equal(imageImplementations.length, 1);
  assert.ok(imageImplementations[0]![0].endsWith("/dist/index.js"));
  const codecImplementations = Object.values(result.metafile.outputs)
    .flatMap(output => Object.entries(output.inputs))
    .filter(([path, input]) => path.includes("/media-codecs/") && input.bytesInOutput > 0);
  // The codec package keeps its lazy decoder/audio and H.264 runtimes separate.
  assert.deepEqual(codecImplementations.map(([path]) => path.slice(path.lastIndexOf("/media-codecs/") + "/media-codecs/".length)).sort(),
    ["dist/index.js", "dist/vendor/runtime.js", "dist/vendor/x264-encoder.js"]);
  const codecBytes = codecImplementations.reduce((total, [, input]) => total + input.bytesInOutput, 0);
  // Published codecs include VP8/VP9 decoders and 8- and 10-bit H.264 chroma paths.
  assert.ok(codecBytes < 12_300_000, `the focused portable codec must remain bounded: ${codecBytes} bytes`);
  const otherCodeBytes = Object.values(result.metafile.outputs)
    .flatMap(output => Object.entries(output.inputs))
    .filter(([path]) => !["/media-codecs/", "/image-ast/", "/pdf-ast/"].some(owner => path.includes(owner)))
    .reduce((total, [, input]) => total + input.bytesInOutput, 0);
  // Published FFprobe includes its own prebuilt media graph. Measure this
  // installed dependency layout rather than substituting sibling source.
  assert.ok(otherCodeBytes < 8_000_000, `command and published dependencies: ${otherCodeBytes} bytes`);
  assert.ok(result.outputFiles[0]!.contents.byteLength < 45_500_000,
    `complete Worker bundle: ${result.outputFiles[0]!.contents.byteLength} bytes`);
});
