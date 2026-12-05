import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";
import { workerdBundle } from "./workerd-bundle.fixture.js";
import fixtures from "../packages/safe-bash-command-imagemagick/src/encipher-fixtures.json" with { type: "json" };

it.each(["browser", "workerd"] as const)("matches native ImageMagick encipher pixels through Rust in %s", async condition => {
  const selected = fixtures.filter(fixture => fixture.size === "5x3");
  expect(selected.length).toBeGreaterThan(0);
  const contents = `import {runConvertCli} from 'safe-bash-command-imagemagick';
    import {decodeImage} from '@poe-code/image-ast/portable';
    export async function result() {
      const outputs = [];
      for (const fixture of ${JSON.stringify(selected)}) {
        const bytes = Uint8Array.from(atob(fixture.source), c => c.charCodeAt(0));
        const files = new Map([['/plain.png', bytes], ['/key.txt', new TextEncoder().encode(fixture.key)]]);
        const converted = await runConvertCli(['/plain.png', '-encipher', '/key.txt', '-define',
          'png:color-type=' + (['PNG32', 'PNG64'].includes(fixture.coder) ? '6' : '2'), '/cipher.png'], files);
        if (converted.exitCode !== 0) throw new Error(converted.stderr);
        const image = decodeImage(files.get('/cipher.png'));
        outputs.push([Array.from(image.data), image.data16 ? Array.from(image.data16) : null]);
      }
      return outputs;
    }`;
  const bundle = await build({ stdin: { contents, resolveDir: process.cwd() }, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? { globalName: "magick" } : {}), outdir: "/memory/imagemagick-rust",
    loader: { ".wasm": "copy" }, write: false, metafile: true });
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith("safe-bash-checksum-engine/dist/aes.js"))).toBe(true);
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.includes("@noble/ciphers"))).toBe(false);
  let output: unknown;
  if (condition === "browser") {
    const context = { Uint8Array, Uint16Array, TextEncoder, TextDecoder, atob, btoa, AbortSignal, AbortController,
      structuredClone, setTimeout, clearTimeout, magick: undefined as { result(): Promise<unknown> } | undefined };
    runInNewContext(bundle.outputFiles![0]!.text, context);
    output = await context.magick!.result();
  } else {
    const runtime = new Miniflare({ compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, "export default {async fetch() {return Response.json(await api.result());}};") });
    try { output = await (await runtime.dispatchFetch("https://imagemagick-rust.test")).json(); }
    finally { await runtime.dispose(); }
  }
  expect(output).toEqual(selected.map(fixture => {
    const image = decodeImage(Buffer.from(fixture.cipher, "base64"));
    return [Array.from(image.data), image.data16 ? Array.from(image.data16) : null];
  }));
});
