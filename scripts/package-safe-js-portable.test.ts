import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createContext, runInContext } from "node:vm";
import { build } from "esbuild";

it.each(["browser", "workerd"])("executes the built SafeJS package and published S3 filesystem under %s conditions", async condition => {
  const directory = fileURLToPath(new URL("../packages/safe-js/", import.meta.url));
  const manifest = JSON.parse(readFileSync(new URL("../packages/safe-js/package.json", import.meta.url), "utf8"));
  const wasm = new Map<string, WebAssembly.Module>();
  const artifact = await build({
    stdin: { resolveDir: directory, contents: `
      import { run, makeFsModule, makeEnvModule, makeTimeModule, makeFailModule, makeMetricModule, makeHarnessModule } from '@poe-platform/safe-js';
      import { run as coreRun } from '@poe-platform/safe-js/core';
      import { makeFsModule as subpathFs } from '@poe-platform/safe-js/modules/fs';
      import { createS3FuseFileSystem, MockS3Client, createS3Transport, writeFuseFile } from '@poe-platform/safe-fs';
      export async function verify() {
        if (makeEnvModule({ allow: ['ABSENT'] }).get('ABSENT') !== undefined) throw new Error('Unexpected ambient environment');
        if (run !== coreRun || makeFsModule !== subpathFs) throw new Error('Divergent portable API identities');
        for (const factory of [makeEnvModule, makeTimeModule, makeFailModule, makeMetricModule, makeHarnessModule])
          if (typeof factory !== 'function') throw new Error('Missing portable module builder');
        const client = new MockS3Client({ buckets: ['test'] });
        const fs = createS3FuseFileSystem({ bucket: 'test', transport: createS3Transport(client, client.capabilities) });
        try {
          await writeFuseFile(fs, '/value', new TextEncoder().encode('portable'));
          const result = await run('import {readFile} from "fs"; return await readFile("/value", "utf8");', {
            modules: { fs: makeFsModule({ adapter: fs }) }
          });
          if (result.returnValue !== 'portable') throw new Error('Installed S3/SafeJS round trip failed');
        } finally { await fs.destroy(); }
      }`.replaceAll("@poe-platform/safe-js", manifest.name) },
    bundle: true, write: false, platform: "browser", conditions: [condition], format: "cjs", metafile: true,
    plugins: [{ name: "workerd-wasm", setup(builder) {
      builder.onResolve({ filter: /\.wasm$/ }, args => {
        const filename = path.resolve(args.resolveDir, args.path);
        wasm.set(filename, new WebAssembly.Module(readFileSync(filename)));
        return { path: filename, external: true };
      });
    } }]
  });
  expect(Object.values(artifact.metafile!.outputs).flatMap(output => output.imports).every(entry => wasm.has(entry.path))).toBe(true);
  expect(Object.keys(artifact.metafile!.inputs).some(filename => filename.includes("/safe-fs/src/"))).toBe(false);
  const module = { exports: {} as { verify(): Promise<void> } };
  runInContext(artifact.outputFiles[0]!.text, createContext({ module, exports: module.exports,
    require: (specifier: string) => {
      const compiled = wasm.get(specifier);
      if (!compiled) throw new Error("Unexpected portable import: " + specifier);
      return compiled;
    },
    TextEncoder, TextDecoder, Uint8Array, Uint8ClampedArray, Uint16Array, Uint32Array, Int8Array, Int16Array, Int32Array,
    Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView, ArrayBuffer, SharedArrayBuffer,
    crypto, structuredClone, setTimeout, clearTimeout, DOMException, AbortController, AbortSignal, URL, atob, btoa }));
  await module.exports.verify();
});
