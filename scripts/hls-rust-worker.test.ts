import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {createCipheriv} from "node:crypto";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {expect, it} from "vitest";
import {parseMp4} from "../packages/mp4-ast/src/mp4.js";
import {workerdBundle} from "./workerd-bundle.fixture.js";

it.each(["browser", "workerd"] as const)("decrypts HLS through Rust in %s", async condition => {
  const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/media/hls-missing.json", import.meta.url), "utf8"));
  const free = Buffer.alloc(65537);
  free.writeUInt32BE(free.length);
  free.write("free", 4);
  const plain = Buffer.concat([Buffer.from(fixture.files["init.mp4"], "base64"),
    Buffer.from(fixture.files["audio0.m4s"], "base64"), free]);
  const key = Buffer.from("0123456789abcdef");
  const cipher = createCipheriv("aes-128-cbc", key, new Uint8Array(16));
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  const contents = `import {hlsAst} from '@poe-code/mp4-ast';
    const encrypted = Uint8Array.from(${JSON.stringify([...encrypted])});
    const key = new TextEncoder().encode('0123456789abcdef');
    const manifest = new TextEncoder().encode('#EXTM3U\\n#EXT-X-KEY:METHOD=AES-128,URI="key",IV=0x00\\n#EXTINF:1,\\npart.mp4\\n#EXT-X-ENDLIST\\n');
    export function result() {
      const parse = () => hlsAst().parse(manifest, {resolveResource: uri => uri === 'key' ? key : encrypted});
      const samples = parse().tracks.map(track => track.samples.map(sample => Array.from(sample.data)));
      encrypted[encrypted.length - 17] ^= ${16 - plain.length % 16};
      let error; try {parse();} catch (cause) {error = cause.message;}
      return {samples, error};
    }`;
  const bundle = await build({stdin: {contents, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "hls"} : {}), outdir: "/memory/hls-aes",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(name => name.endsWith("safe-bash-checksum-engine/dist/aes.js"))).toBe(true);
  let result: {samples: number[][][]; error?: string};
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      hls: undefined as {result(): typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.hls!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};')});
    try {result = await (await runtime.dispatchFetch("https://hls.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(result.samples).toEqual(parseMp4(plain).tracks.map(track => track.samples.map(sample => [...sample.data])));
  expect(result.error).toMatch(/padding/i);
});
