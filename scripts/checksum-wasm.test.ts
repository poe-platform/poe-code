import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {createCipheriv, createHash, createHmac, pbkdf2Sync} from "node:crypto";
import {readFileSync, existsSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {crc32, inflateSync} from "node:zlib";
import {expect, it} from "vitest";
import path from "node:path";
import {installedPackage} from "./safe-bash-published.fixture.js";
import {workerdBundle} from "./workerd-bundle.fixture.js";
import {rasterPng} from "../packages/safe-bash-docx-engine/tests/fixtures/raster.js";
import {mediaFixture} from "../packages/safe-bash-presentation-engine/tests/fixtures/media.js";

const source = 'export {sha1} from "safe-bash-checksum-engine/sha1"; export {sha256} from "safe-bash-checksum-engine/sha256"; export {md5} from "safe-bash-checksum-engine/md5";';
const variantsSource = source + 'import {createHasher} from "safe-bash-checksum-engine"; export const sha512_224 = createHasher("sha512/224"), sha512_256 = createHasher("sha512/256"), ripemd160 = createHasher("ripemd160");';
const numericSource = 'import {evalSyncChecksum} from "safe-bash-checksum-engine"; export const results = ["crc", "crc32b", "bsd", "sysv"].map(algorithm => evalSyncChecksum("cksum", new TextEncoder().encode("abc"), ["-a", algorithm]));';
const numericExpected = ["1219131554 3\n", "891568578 3\n", "16556     1\n", "294 1\n"];

it.each(["browser", "workerd"] as const)("runs XLS RC4 through shared Rust in %s", async condition => {
  const contents = `import {createRc4Cipher} from '${path.join(installedPackage("@poe-code/spreadsheet-format-xls"), "dist/biff-encryption.js")}';
    export function result() {
      const key = new TextEncoder().encode('Key'), bytes = new TextEncoder().encode('Plaintext');
      const cipher = createRc4Cipher(key, {signal: new AbortController().signal});
      key.fill(0);
      try {
        cipher.xor(bytes.subarray(0, 3));
        cipher.xor(bytes.subarray(3));
        return Array.from(bytes);
      } finally {cipher.close();}
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "xls"} : {}), outdir: "/memory/xls-rc4",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith("safe-bash-checksum-engine/dist/rc4.js"))).toBe(true);
  const expected = Array.from(Buffer.from("bbf316e8d940af0ad3", "hex"));
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, AbortController,
      xls: undefined as {result(): number[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.xls!.result())).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};')});
    try {expect(await (await runtime.dispatchFetch("https://xls-rc4.test")).json()).toEqual(expected);}
    finally {await runtime.dispose();}
  }
});

it.each(["browser", "workerd"] as const)("runs synchronous OpenSSL AES through Rust in %s", async condition => {
  const salt = Buffer.from("0102030405060708", "hex"), key = pbkdf2Sync("password", salt, 2, 48, "sha256");
  const input = Uint8Array.from({length: 257}, (_, i) => i * 197 + 11);
  const cipher = createCipheriv("aes-256-cbc", key.subarray(0, 32), key.subarray(32));
  const wire = Buffer.concat([Buffer.from("Salted__"), salt, cipher.update(input), cipher.final()]);
  const contents = `import {evalSyncOpenssl} from '@poe-platform/safe-bash/commands/openssl';
    export function result() {
      let output;
      const status = evalSyncOpenssl(new Uint8Array(${JSON.stringify(Array.from(wire))}),
        ['enc', '-aes-256-cbc', '-d', '-pbkdf2', '-iter', '2', '-k', 'password', '-out', '/plain'], undefined,
        (_, bytes) => {output = bytes; return true;});
      if (status !== '') throw new Error('synchronous OpenSSL decryption failed');
      return Array.from(output);
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {}), outdir: "/memory/openssl-sync-aes",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith("safe-bash-checksum-engine/dist/aes.js"))).toBe(true);
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, btoa, AbortSignal, AbortController,
      openssl: undefined as {result(): number[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.openssl!.result())).toEqual(Array.from(input));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};')});
    try {expect(await (await runtime.dispatchFetch("https://openssl-sync.test")).json()).toEqual(Array.from(input));}
    finally {await runtime.dispose();}
  }
});

it.each(["browser", "workerd"] as const)("runs OpenSSL encryption through Rust in %s", async condition => {
  const contents = `import {createOpensslCommand} from 'safe-bash-command-openssl';
    import {createMemoryFuseFileSystem, writeFuseFile, readFuseFile} from '@poe-code/safe-fs/core';
    import {RustHash} from 'safe-bash-checksum-engine';
    export async function result() {
      const original = RustHash.pbkdf2Async, outputs = []; let calls = 0;
      RustHash.pbkdf2Async = (...args) => {calls++; return original(...args);};
      try {
        for (const cipher of ['aes-128-cbc', 'aes-256-cbc', 'aes-256-ctr']) {
          const fs = createMemoryFuseFileSystem();
          await writeFuseFile(fs, '/input', Uint8Array.from({length: 257}, (_, i) => i * 197 + 11));
          const context = {command: 'openssl', args: ['enc', '-' + cipher, '-pbkdf2', '-iter', '513', '-k', 'password',
            '-S', '0102030405060708', '-in', '/input', '-out', '/output'], cwd: '/', env: {}, fs,
            signal: new AbortController().signal, stdin: (async function* () {})(), stdout: {async write() {}},
            stderr: {async write(bytes) {throw new Error(new TextDecoder().decode(bytes));}}};
          const result = await createOpensslCommand().execute(context);
          if (result.exitCode !== 0) throw new Error('OpenSSL command failed');
          outputs.push(Array.from(await readFuseFile(fs, '/output')));
        }
        return {calls, outputs};
      } finally {RustHash.pbkdf2Async = original;}
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {}), outdir: "/memory/openssl-kdf",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith("safe-bash-checksum-engine/dist/aes.js"))).toBe(true);
  let output: unknown;
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, crypto: {getRandomValues: crypto.getRandomValues.bind(crypto)}, atob, btoa, AbortSignal, AbortController, setTimeout, clearTimeout,
      openssl: undefined as {result(): Promise<unknown>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    output = await context.openssl!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.result());}};')});
    try {output = await (await runtime.dispatchFetch("https://openssl-kdf.test")).json();}
    finally {await runtime.dispose();}
  }
  const outputs = ["aes-128-cbc", "aes-256-cbc", "aes-256-ctr"].map(cipher => {
    const keyBytes = cipher === "aes-128-cbc" ? 16 : 32;
    const key = pbkdf2Sync("password", Buffer.from("0102030405060708", "hex"), 513, keyBytes + 16, "sha256");
    const native = createCipheriv(cipher, key.subarray(0, keyBytes), key.subarray(keyBytes));
    return Array.from(Buffer.concat([native.update(Uint8Array.from({length: 257}, (_, i) => i * 197 + 11)), native.final()]));
  });
  expect(output).toEqual({calls: 3, outputs});
});

it.each(["browser", "workerd"] as const)("preserves ODS ciphertext through Rust cryptography in %s", async condition => {
  const contents = `import {encryptOdfParts, odfEncryptionProfiles} from '@poe-code/spreadsheet-format-ods/odf-encrypted-write';
    import {createOdfXml} from '@poe-code/spreadsheet-engine/codecs/odf-write-support';
    export async function result() {
      const context = {signal: new AbortController().signal, own() {}, environment: {env: {}, locale: 'C', timezone: 'UTC'},
        limits: {inputBytes: 2e6, outputBytes: 2e6, cells: 5000, sheets: 10, operations: 1e9},
        password: {async read() {return 'test password';}}, entropy: {async read({length}) {return Uint8Array.from({length}, (_, i) => i + 1);}}};
      const members = new Map([['content.xml', Uint8Array.from({length: 40001}, (_, i) => i % 251)]]), outputs = [];
      for (const name of ['odf12-aes256-cbc', 'odf12-blowfish-cfb64']) {
        const part = (await encryptOdfParts(members, context, createOdfXml(context, true), odfEncryptionProfiles.get(name))).get('content.xml');
        outputs.push([Array.from(part.bytes), part.declaration]);
      }
      return outputs;
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "ods"} : {}), outdir: "/memory/ods-hash",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  for (const name of ["sha1", "sha256", "aes"]) expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith(`safe-bash-checksum-engine/dist/${name}.js`))).toBe(true);
  let outputs: [number[], string][];
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, btoa, AbortSignal, AbortController, setTimeout, clearTimeout,
      ods: undefined as {result(): Promise<[number[], string][]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    outputs = await context.ods!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.result());}};')});
    try {outputs = await (await runtime.dispatchFetch("https://ods-hash.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(outputs.map(([bytes, declaration]) => [createHash("sha256").update(Uint8Array.from(bytes)).digest("hex"),
    createHash("sha256").update(declaration).digest("hex")])).toEqual([
    ["973b1093fe1a7e2501161348dee48b7742e5622a725ad6a39f9d70d564ae76e9", "0fb93398f3049912ce6678886135f7a14add0857860d21629f429416aec4c1ca"],
    ["0874881b7bd22cd3f3bdf58db3de4802b8468db3cbb7c3982067b40e309ae8b7", "4649377e58bf2404fe90ad30caafe6fd6b9622b658ff7c931c87bcf033ecfd6a"]
  ]);
});

it.each(["browser", "workerd"] as const)("preserves XLS ciphertext through Rust hashing in %s", async condition => {
  const contents = `import {encryptBiffStream, createBiffEncryptionHeader, biffEncryptionProfiles} from '@poe-code/spreadsheet-format-xls/biff-encrypted-write';
    import {BiffOutput, words} from '@poe-code/spreadsheet-format-xls/biff-write-binary';
    export async function result() {
      const context = {signal: new AbortController().signal, own() {}, environment: {env: {}, locale: 'C', timezone: 'UTC'},
        limits: {inputBytes: 2e6, outputBytes: 2e6, cells: 5000, sheets: 10, operations: 100},
        password: {async read() {return 'password';}}, entropy: {async read() {return Uint8Array.from({length: 32}, (_, i) => i + 1);}}};
      const outputs = [];
      for (const name of ['rc4', 'rc4-cryptoapi-40-properties', 'rc4-cryptoapi-128']) {
        const profile = biffEncryptionProfiles.get(name), output = new BiffOutput(context, 65535);
        output.record(0x809, words(0x600, 5)); output.record(0x2f, createBiffEncryptionHeader(profile));
        output.record(0x85, Uint8Array.from({length: 100}, (_, i) => i));
        output.record(0x1234, Uint8Array.from({length: 40001}, (_, i) => i % 251)); output.record(10);
        const bytes = output.finish(); await encryptBiffStream(bytes, context, profile); outputs.push(Array.from(bytes));
      }
      return outputs;
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "xls"} : {}), outdir: "/memory/xls-hash",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  for (const name of ["md5", "sha1"]) expect(Object.keys(bundle.metafile!.inputs).some(input => input.endsWith(`safe-bash-checksum-engine/dist/${name}.js`))).toBe(true);
  let bytes: number[][];
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      xls: undefined as {result(): Promise<number[][]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    bytes = await context.xls!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.result());}};')});
    try {bytes = await (await runtime.dispatchFetch("https://xls-hash.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(bytes.map(bytes => createHash("sha256").update(Uint8Array.from(bytes)).digest("hex"))).toEqual([
    "38c855c4cbabe4f9b09d70c70bc57c45020f4cfcaf4d9afb7a667578bee4845f",
    "2862a38a30be8ca77888501e1f0da44458b453cfb0662ca36bf7f9963d7a2f65",
    "98a88a3f34d22c97b4fb1446e069201fece0672c7b7011dea25f992b9ad202e2"
  ]);
});

it.each(["browser", "workerd"] as const)("preserves EPUB publication identities with Rust in %s", async condition => {
  const contents = `import {writeDocument} from 'safe-bash-command-pandoc';
    export async function result() {
      const doc = {blocks: [{t: 'Header', c: [1, ['', [], []], [{t: 'Str', c: 'Rust publication'}]]},
        {t: 'Para', c: [{t: 'Str', c: 'Bounded digest input '.repeat(6000)}]}], metadata: {}, resources: []};
      const output = await writeDocument(doc, {to: 'epub', yes: true}, {yield: async () => {}});
      return Array.from(output.bytes);
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "epub"} : {}), outdir: "/memory/epub-sha256",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(name => name.endsWith("safe-bash-checksum-engine/dist/sha256.js"))).toBe(true);
  let bytes: number[];
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, AbortSignal, AbortController, structuredClone, setTimeout, clearTimeout,
      epub: undefined as {result(): Promise<number[]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    bytes = await context.epub!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.result());}};')});
    try {bytes = await (await runtime.dispatchFetch("https://epub-sha256.test")).json();}
    finally {await runtime.dispose();}
  }
  // Captured with the original TypeScript SHA-256 implementation.
  expect(createHash("sha256").update(Uint8Array.from(bytes)).digest("hex"))
    .toBe("6cdf1ea350d673401582721f9dc42b9b1d1b6bbd947272702e37218f33307169");
});

it.each(["browser", "workerd"] as const)("preserves original JPEG bytes in PDF through Rust hashing in %s", async condition => {
  const contents = `import {decodeImage, encodeImage} from '@poe-code/image-ast/portable';
    import {PdfDocument, dictGet} from '@poe-code/pdf-ast';
    const jpeg = encodeImage({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 255, 0, 128, 255, 255),
      format: 'raw', channels: 3, space: 'srgb', depth: 'uchar', density: 72, hasAlpha: false}, {format: 'jpeg'}).data;
    const decoded = decodeImage(jpeg);
    const pdf = PdfDocument.load(encodeImage(decoded, {format: 'pdf'}).data);
    const objects = pdf.cos.resolveDict(dictGet(pdf.getPage(0).getResourcesDict(), 'XObject'));
    const image = pdf.cos.resolve(objects.entries[0].value);
    export const result = {source: Array.from(jpeg), embedded: Array.from(image.rawBytes), filter: dictGet(image.dict, 'Filter').decoded};`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "jpeg"} : {}), outdir: "/memory/jpeg-sha256",
    loader: {".wasm": "copy"}, write: false});
  let result: {source: number[]; embedded: number[]; filter: string};
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      jpeg: undefined as {result: typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.jpeg!.result;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result);}};')});
    try {result = await (await runtime.dispatchFetch("https://jpeg-sha256.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(result.filter).toBe("DCTDecode");
  expect(result.embedded).toEqual(result.source);
});

it.each(["browser", "workerd"] as const)("encodes spreadsheet PNG checksums and compression through Rust in %s", async condition => {
  const contents = `import {encodeGraphImage} from '@poe-code/spreadsheet-engine/rendering/images/codecs';
    const width = 257, height = 65, rgba = Uint8Array.from({length: width * height * 4}, (_, i) => i * 37 + 11);
    export async function result() {return Array.from(await encodeGraphImage({width, height, commands: [], raster: {width, height, rgba}}, 'png', {
      signal: new AbortController().signal, own() {}, environment: {env: {}, locale: 'C', timezone: 'UTC'},
      limits: {inputBytes: 100000, outputBytes: 100000, cells: 1000, sheets: 10, operations: 100, workbookWork: 100000}
    }));}`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "png"} : {}), outdir: "/memory/spreadsheet-png",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  const inputs = Object.keys(bundle.metafile!.inputs);
  expect(inputs.some(name => name.endsWith("safe-bash-checksum-engine/dist/crc32.js"))).toBe(true);
  expect(inputs.some(name => name.endsWith("safe-bash-byte-codec-engine/dist/deflate.js"))).toBe(true);
  let bytes: number[];
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      png: undefined as {result(): Promise<number[]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    bytes = await context.png!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.result());}};')});
    try { bytes = await (await runtime.dispatchFetch("https://spreadsheet-png.test")).json(); }
    finally { await runtime.dispose(); }
  }
  const png = Buffer.from(bytes), parts = [];
  expect(png.length).toBeLessThan(257 * 65 * 4 / 2);
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    expect(png.readUInt32BE(at + 8 + length)).toBe(crc32(png.subarray(at + 4, at + 8 + length)));
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const expected = Buffer.alloc((257 * 4 + 1) * 65);
  for (let y = 0; y < 65; y++) {
    for (let x = 0; x < 257 * 4; x++) expected[y * (257 * 4 + 1) + x + 1] = ((y * 257 * 4 + x) * 37 + 11) & 255;
  }
  expect(inflateSync(Buffer.concat(parts))).toEqual(expected);
});

it.each(["browser", "workerd"] as const)("validates NUT frame CRCs through Rust in %s", async condition => {
  const contents = `import {nutAst, allMediaAsts} from '@poe-code/mp4-ast';
    const ast = nutAst(), raw = allMediaAsts().find(plugin => plugin.id === 's16le');
    const pcm = Uint8Array.from({length: 24000}, (_, i) => i % 256);
    const doc = raw.parse(pcm, {sampleRate: 8000, channels: 2, decodeAudio: false});
    const bytes = ast.serialize(doc, {audioCodec: 'copy'});
    const samples = ast.parse(bytes, {decodeAudio: false}).tracks[0].samples;
    const damaged = bytes.slice(); damaged[samples[0].offset - 1] ^= 1;
    let error; try {ast.parse(damaged, {decodeAudio: false});} catch (cause) {error = cause.message;}
    export const result = {bytes: Array.from(bytes), samples: samples.length, error};`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "nut"} : {}), outdir: "/memory/nut",
    loader: {".wasm": "copy"}, write: false});
  let result: {bytes: number[]; samples: number; error?: string};
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      nut: undefined as {result: typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.nut!.result;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result);}};')});
    try { result = await (await runtime.dispatchFetch("https://nut.test")).json(); }
    finally { await runtime.dispose(); }
  }
  expect(result.samples).toBe(12);
  expect(result.error).toBe("Invalid NUT frame checksum");
  // Captured before replacing the TypeScript NUT checksum implementations.
  expect(createHash("sha256").update(Uint8Array.from(result.bytes)).digest("hex"))
    .toBe("d8689e03ca821fba13ca2ed460d24c423a36f9f021a2f0d21f75b36e1eab184f");
});

it.each(["browser", "workerd"] as const)("preserves Ogg page checksums and FLAC MD5 in %s", async condition => {
  const contents = `import {encodeWav, readOgg} from '@poe-code/audio-ast';
    import {parseWav, oggAst} from '@poe-code/mp4-ast';
    const doc = parseWav(encodeWav({sampleRate: 48000,
      channels: [Float64Array.from({length: 65537}, (_, i) => Math.sin(i * 0.1) * 0.4)]}));
    const ogg = oggAst().serialize(doc, {audioCodec: 'flac'});
    export const result = {bytes: Array.from(ogg), packets: readOgg(ogg).packets.length};`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "ogg"} : {}), outdir: "/memory/ogg",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  expect(Object.keys(bundle.metafile!.inputs).some(name => name.endsWith("safe-bash-checksum-engine/dist/crc32-be.js"))).toBe(true);
  expect(Object.keys(bundle.metafile!.inputs).some(name => name.endsWith("safe-bash-checksum-engine/dist/md5.js"))).toBe(true);
  let result: {bytes: number[]; packets: number};
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      ogg: undefined as {result: typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.ogg!.result;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result);}};')});
    try { result = await (await runtime.dispatchFetch("https://ogg.test")).json(); }
    finally { await runtime.dispose(); }
  }
  expect(result.packets).toBe(35);
  // Captured with both original TypeScript Ogg checksum implementations.
  expect(createHash("sha256").update(Uint8Array.from(result.bytes)).digest("hex"))
    .toBe("97dea4b819f5c32470ca64d5388b6cd5105724114a217a8cb13ce1cc4501d319");
});

it.each(["browser", "workerd"] as const)("preserves Matroska CRC32 output in %s", async condition => {
  const input = readFileSync(new URL("../packages/mp4-ast/src/fixtures/vp9-alpha.webm", import.meta.url));
  const contents = `import {parseMkv, serializeMkv} from '@poe-code/mp4-ast';
    const doc = parseMkv(Uint8Array.from(${JSON.stringify([...input])}));
    doc.attachments = [{tags: {filename: 'data.bin', mimetype: 'application/octet-stream'},
      data: Uint8Array.from({length: 65537}, (_, i) => i * 37 + 11), size: 65537}];
    export const bytes = Array.from(serializeMkv(doc));`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "mkv"} : {}), outdir: "/memory/mkv",
    loader: {".wasm": "copy"}, write: false});
  let bytes: number[];
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      mkv: undefined as {bytes: number[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    bytes = context.mkv!.bytes;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.bytes);}};')});
    try { bytes = await (await runtime.dispatchFetch("https://mkv.test")).json(); }
    finally { await runtime.dispose(); }
  }
  // Captured before replacing the local CRC table with the shared Rust engine.
  expect(createHash("sha256").update(Uint8Array.from(bytes)).digest("hex"))
    .toBe("de1a00f11c835474e5a38756414c024c7294e43e0f65779f3e025b9009a9e1cc");
});

it.each(["browser", "workerd"] as const)("encodes Mermaid PNG checksums and compression through Rust in %s", async condition => {
  const contents = `import {encodeRgbaToPng, decodePngToRgba} from 'safe-bash-command-mmdc';
    const rgba = Uint8Array.from({length: 257 * 65 * 4}, (_, i) => i * 37 + 11);
    const png = encodeRgbaToPng(rgba, 257, 65), decoded = decodePngToRgba(png);
    export const result = {png: Array.from(png), same: rgba.every((b, i) => b === decoded.rgba[i])};`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "png"} : {}), outdir: "/memory/mmdc",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  const inputs = Object.keys(bundle.metafile!.inputs);
  expect(inputs.some(name => name.endsWith("safe-bash-checksum-engine/dist/crc32.js"))).toBe(true);
  expect(inputs.some(name => name.endsWith("safe-bash-byte-codec-engine/dist/deflate.js"))).toBe(true);
  expect(inputs.some(name => name.endsWith("safe-bash-byte-codec-engine/dist/inflate.js"))).toBe(true);
  let result: {png: number[]; same: boolean};
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, atob, AbortSignal, AbortController,
      png: undefined as {result: typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.png!.result;
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result);}};')});
    try { result = await (await runtime.dispatchFetch("https://mmdc.test")).json(); }
    finally { await runtime.dispose(); }
  }
  expect(result.same).toBe(true);
  // Compressed bytes change with the encoder; native zlib must recover the same scanlines.
  const png = Buffer.from(result.png), parts = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    expect(png.readUInt32BE(at + 8 + length)).toBe(crc32(png.subarray(at + 4, at + 8 + length)));
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const expected = Buffer.alloc((257 * 4 + 1) * 65);
  for (let y = 0; y < 65; y++) {
    const row = y * (257 * 4 + 1);
    expected[row] = 1;
    for (let x = 0; x < 257 * 4; x++) {
      const at = y * 257 * 4 + x;
      expected[row + x + 1] = ((at * 37 + 11) - (x >= 4 ? (at - 4) * 37 + 11 : 0)) & 255;
    }
  }
  expect(inflateSync(Buffer.concat(parts))).toEqual(expected);
});

it("preserves PPTX fingerprints across buffered and streaming Rust hashes in Workerd", async () => {
  const input = mediaFixture({shapeExtra: "<!--" + "x".repeat(65537) + "-->"});
  const contents = `export {createPptxCommandEngine} from 'safe-bash-command-pptx/engine';
    export {createMemoryFuseFileSystem, readFuseDirectory} from '@poe-code/safe-fs/core';`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/pptx-hashes",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, `export default {async fetch(request) {
      const input = new Uint8Array(await request.arrayBuffer()), fs = api.createMemoryFuseFileSystem();
      const engine = api.createPptxCommandEngine(), signal = new AbortController().signal;
      const args = ['media', 'list', '/deck.pptx', '--json'].map(arg => new TextEncoder().encode(arg));
      const buffered = await engine.execute({args, signal, readInput: async () => input});
      const chunks = [];
      const streamed = await engine.execute({args, signal, readInput: async () => {throw new Error('buffered input forbidden');}, streaming: {
        workingStorage: {fs, directory: '/', cacheBytes: 16384},
        openInput: async () => ({size: input.length, async read(p, n) {return input.subarray(p, p + n);},
          async *stream() {for (let p = 0; p < input.length; p += 997) yield input.subarray(p, p + 997);}}),
        stdout: {async write(bytes) {chunks.push(new Uint8Array(bytes));}},
        stderr: {async write() {throw new Error('unexpected diagnostic');}}
      }});
      chunks.push(streamed.stdout);
      const output = new Uint8Array(chunks.reduce((sum, bytes) => sum + bytes.length, 0));
      let offset = 0; for (const bytes of chunks) {output.set(bytes, offset); offset += bytes.length;}
      const text = new TextDecoder().decode(output), data = JSON.parse(text);
      return Response.json({status: [buffered.exitCode, streamed.exitCode],
        same: text === new TextDecoder().decode(buffered.stdout),
        fingerprints: data.data.occurrences.map(item => item.location.fingerprint), scratch: await api.readFuseDirectory(fs, '/')});
    }};`)});
  try {
    const response = await runtime.dispatchFetch("https://pptx.test", {method: "POST", body: input});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({status: [0, 0], same: true,
      fingerprints: Array(4).fill(createHash("sha256").update(input).digest("hex")), scratch: []});
  } finally { await runtime.dispose(); }
});

it.each(["browser", "workerd"] as const)("hashes FFmpeg Murmur3 packets through Rust in %s", async condition => {
  const vectors = readFileSync(new URL("../packages/safe-bash-checksum-engine/tests/fixtures/murmur3.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" "));
  const contents = `import {murmur3} from "${path.join(installedPackage("safe-bash-command-ffmpeg"), "dist/murmur3.js")}";
    export const results = ${JSON.stringify(vectors)}.map(([length]) => {
      const input = Uint8Array.from({length: Number(length)}, (_, i) => i * 37 + 11);
      const chunks = [input.subarray(0, 7), input.subarray(7, 65536), input.subarray(65536)];
      return Array.from(murmur3(chunks, {checkCpu() {}}), b => b.toString(16).padStart(2, '0')).join('');
    });`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "hashes"} : {}), outdir: "/memory/murmur3",
    loader: {".wasm": "copy"}, write: false});
  const expected = vectors.map(([, digest]) => digest);
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController,
      hashes: undefined as {results: string[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.hashes!.results)).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() { return Response.json(api.results); }};')});
    try { expect(await (await runtime.dispatchFetch("https://murmur3.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("shares seeded Adler-32 through Rust in %s", async condition => {
  const vectors = readFileSync(new URL("../packages/safe-bash-checksum-engine/tests/fixtures/adler32.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" ").map(Number)).filter(([length]) => length === 65537);
  expect(vectors.map(([, seed]) => seed)).toEqual([0, 1, 0x12345678, 0xffffffff]);
  const contents = `import {adler32} from "safe-bash-checksum-engine/adler32";
    export const results = ${JSON.stringify(vectors)}.map(([length, seed]) => {
      const input = Uint8Array.from({length}, (_, i) => i * 197 + 11);
      return [adler32(input, seed), adler32(input.subarray(65536), adler32(input.subarray(0, 65536), seed))];
    });`;
  const expected = vectors.map(([, , value]) => [value, value]);
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "checksums"} : {}), outdir: "/memory/adler32",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {Uint8Array, ArrayBuffer, WebAssembly, atob,
      checksums: undefined as {results: number[][]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.checksums!.results, row => Array.from(row))).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() { return Response.json(api.results); }};')});
    try { expect(await (await runtime.dispatchFetch("https://adler32.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it("authenticates Python package snapshots through shared Rust in Workerd", async () => {
  const input = Uint8Array.from({length: 65537}, (_, i) => (i * 197 + 11) & 255);
  const hashes = ["md5", "sha1", "sha224", "sha256", "sha384", "sha512"].map(name => [name, createHash(name).update(input).digest("hex")]);
  const contents = `export {snapshotPythonSourceArchive} from '${path.join(installedPackage("safe-bash-command-python"), "dist/source-download.js")}';
    export {openPythonPackageFile} from '${path.join(installedPackage("safe-bash-command-python"), "dist/package-file.js")}';
    export {createMemoryFuseFileSystem, writeFuseFile} from '@poe-code/safe-fs/core';`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/python-hashes",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, `export default {async fetch(request) {
      const fs = api.createMemoryFuseFileSystem(), signal = new AbortController().signal;
      await api.writeFuseFile(fs, '/source', new Uint8Array(await request.arrayBuffer()));
      const context = {fs, signal, cwd: '/'}, results = [];
      for (const [algorithm, digest] of ${JSON.stringify(hashes)}) {
        const target = '/snapshot-' + algorithm;
        await api.snapshotPythonSourceArchive('/source', target, 'https://packages.example/source#' + algorithm + '=' + digest, Infinity, context);
        const file = await api.openPythonPackageFile(context, target, Infinity);
        try { results.push([algorithm, file.key, file.size]); } finally { await file.close(); }
        try {
          await api.snapshotPythonSourceArchive('/source', '/invalid-' + algorithm, 'https://packages.example/source#' + algorithm + '=00', Infinity, context);
          throw new Error('corrupt digest accepted');
        } catch (error) { if (error.message !== 'Python source archive integrity mismatch: ' + algorithm) throw error; }
      }
      return Response.json(results);
    }};`)});
  try {
    const response = await runtime.dispatchFetch("https://python.test", {method: "POST", body: input});
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(hashes.map(([name]) => [name, createHash("sha256").update(input).digest("hex"), input.length]));
  } finally { await runtime.dispose(); }
});

it("shares traditional ZIP encryption with native Rust in Workerd", async () => {
  const vectors = readFileSync(new URL("../packages/safe-bash-checksum-engine/tests/fixtures/zip-crypto.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#"))
    .map(line => line.split(" ").map(hex => Array.from(Buffer.from(hex, "hex"))));
  const contents = `import {zipCrypto} from '${path.join(installedPackage("safe-bash-zip-engine"), "dist/zip/crypto.js")}';
    export async function results() {
      const results = [];
      for (const [password, plain, encrypted] of ${JSON.stringify(vectors)}) {
        for (const decode of [false, true]) {
          const source = (async function* () { for (const byte of decode ? encrypted : plain) yield Uint8Array.of(byte); })();
          const bytes = [];
          for await (const chunk of zipCrypto(source, new Uint8Array(password), decode, new AbortController().signal)) bytes.push(...chunk);
          results.push(bytes);
        }
      }
      return results;
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/zip-crypto",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(bundle, 'export default {async fetch() { return Response.json(await api.results()); }};')});
  try {
    const response = await runtime.dispatchFetch("https://zip-crypto.test");
    expect(await response.json()).toEqual(vectors.flatMap(([, plain, encrypted]) => [encrypted, plain]));
  } finally { await runtime.dispose(); }
});

it.each(["browser", "workerd"] as const)("shares non-reflected CRC32 through Rust in %s", async condition => {
  const vectors = readFileSync(new URL("../packages/safe-bash-checksum-engine/tests/fixtures/crc32-be.txt", import.meta.url), "utf8")
    .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" ").map(Number)).filter(([length]) => length === 65537);
  expect(vectors.map(([, seed]) => seed)).toEqual([0, 0x12345678, 0xffffffff]);
  const contents = `import {crc32Be} from "safe-bash-checksum-engine/crc32-be";
    export const results = ${JSON.stringify(vectors)}.map(([length, seed]) => {
      const bytes = Uint8Array.from({length}, (_, i) => i * 197 + 11);
      return crc32Be(bytes.subarray(65536), crc32Be(bytes.subarray(0, 65536), seed));
    });`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "checksums"} : {}), outdir: "/memory/crc32-be",
    loader: {".wasm": "copy"}, write: false});
  const expected = vectors.map(([, , checksum]) => checksum);
  if (condition === "browser") {
    const context = {atob, checksums: undefined as {results: number[]} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.checksums!.results)).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.results);}};')});
    try { expect(await (await runtime.dispatchFetch("https://crc32-be.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("shares seeded ZIP and office CRC32 through Rust in %s", async condition => {
  const contents = `import {crc32} from "safe-bash-checksum-engine/crc32";
    import {crc32 as zipCrc32} from "${path.join(installedPackage("safe-bash-zip-engine"), "dist/zip-format.js")}";
    import {crc32 as officeCrc32} from "${path.join(installedPackage("@poe-code/office-package"), "dist/zip.js")}";
    import {createStoredZipArchive} from "${path.join(installedPackage("@poe-code/office-package"), "dist/zip-sync.js")}";
    const input = new Uint8Array(131073).fill(197);
    export const results = [crc32, zipCrc32, officeCrc32].map(checksum =>
      [0, 0x12345678, 0xffffffff].map(seed => checksum(input.subarray(65536), checksum(input.subarray(0, 65536), seed))));
    export const stored = new DataView(createStoredZipArchive({"input.bin": input}).buffer).getUint32(14, true);`;
  const input = new Uint8Array(131073).fill(197);
  const expected = [0, 0x12345678, 0xffffffff].map(seed => crc32(input, seed));
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "checksums"} : {}), outdir: "/memory/crc32",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, WebAssembly, atob, AbortSignal, AbortController,
      checksums: undefined as {results: number[][]; stored: number} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(Array.from(context.checksums!.results, row => Array.from(row))).toEqual([expected, expected, expected]);
    expect(context.checksums!.stored).toBe(expected[0]);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() { return Response.json({results: api.results, stored: api.stored}); }};')});
    try { expect(await (await runtime.dispatchFetch("https://crc32.test")).json())
      .toEqual({results: [expected, expected, expected], stored: expected[0]}); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("hashes ffprobe packet streams through shared Rust in %s", async condition => {
  const contents = `import {packetSourceHash} from "${path.join(installedPackage("safe-bash-command-ffprobe"), "dist/packet-hash.js")}"; export async function results() { const input = new Uint8Array(131073).fill(197); const results = []; for (const algorithm of ["md5", "sha160", "sha224", "sha256", "sha384", "sha512"]) { const value = packetSourceHash({size: input.length, async read(offset, length) { return input.subarray(offset, offset + length); }}, 0, input.length, algorithm); for await (const text of value.chunks()) results.push(text); } return results; }`;
  const input = new Uint8Array(131073).fill(197);
  const expected = ["md5", "sha160", "sha224", "sha256", "sha384", "sha512"].map(algorithm =>
    algorithm.toUpperCase() + ":" + createHash(algorithm === "sha160" ? "sha1" : algorithm).update(input).digest("hex"));
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "probe"} : {}), outdir: "/memory/probe-hashes",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController, setTimeout,
      probe: undefined as {results(): Promise<string[]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(await context.probe!.results()).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() { return Response.json(await api.results()); }};')});
    try { expect(await (await runtime.dispatchFetch("https://probe.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("verifies DOCX pixels and image identities through shared Rust in %s", async condition => {
  const input = rasterPng();
  const contents = `import {Image} from "${path.join(installedPackage("safe-bash-docx-engine"), "dist/index.js")}";
    import {admitControlPng} from "${path.join(installedPackage("safe-bash-docx-engine"), "dist/control-picture.js")}";
    export async function results() {
      const bytes = await admitControlPng(new Uint8Array(${JSON.stringify(Array.from(input))}), {signal: new AbortController().signal});
      return (await Image.from_blob(bytes)).sha1;
    }`;
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "docx"} : {}), outdir: "/memory/docx-hashes",
    loader: {".wasm": "copy"}, write: false});
  const expected = createHash("sha1").update(input).digest("hex");
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController,
      docx: undefined as {results(): Promise<string>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(await context.docx!.results()).toBe(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() { return Response.json(await api.results()); }};')});
    try { expect(await (await runtime.dispatchFetch("https://docx.test")).json()).toBe(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("hashes GitHub provider inputs through shared Rust in %s", async condition => {
  const contents = `import {createDefaultOpenSslProvider} from "${path.join(installedPackage("safe-bash-command-gh"), "dist/index.js")}"; export async function results() { const provider = createDefaultOpenSslProvider(); const input = new Uint8Array(131073).fill(197); return (await Promise.all([provider.sha1(input), provider.sha256(input), provider.hmacSha256("κλειδί", input)])).map(bytes => Array.from(bytes)); }`;
  const input = new Uint8Array(131073).fill(197);
  const expected = [createHash("sha1").update(input).digest(), createHash("sha256").update(input).digest(),
    createHmac("sha256", "κλειδί").update(input).digest()].map(bytes => Array.from(bytes));
  const bundle = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "gh"} : {}), outdir: "/memory/gh-hashes",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController,
      gh: undefined as {results(): Promise<number[][]>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    expect(await context.gh!.results()).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() { return Response.json(await api.results()); }};')});
    try { expect(await (await runtime.dispatchFetch("https://gh.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("applies AES and Blowfish through shared Rust WASM in %s", async condition => {
  const contents = 'import {RustBlowfishCfb} from "safe-bash-checksum-engine/blowfish"; import {RustAes} from "safe-bash-checksum-engine/aes"; const aes = new RustAes(new Uint8Array(32)); const encrypted = aes.xorZipCtr(new Uint8Array(37), 15); const iv = new Uint8Array(16); const cbc = aes.encryptCbc(new Uint8Array(29), iv); const blowfish = new RustBlowfishCfb(new Uint8Array(8), new Uint8Array(8), 8); const block = new Uint8Array(8); blowfish.transform(block); blowfish.destroy(); export const results = [encrypted, cbc, aes.decryptCbc(cbc, iv), block].map(bytes => Array.from(bytes)); aes.destroy();';
  const counters = Buffer.alloc(64);
  for (let block = 0; block < 4; block++) counters.writeBigUInt64LE(BigInt(block + 1), block * 16);
  const cipher = createCipheriv("aes-256-ecb", new Uint8Array(32), null);
  cipher.setAutoPadding(false);
  const cbc = createCipheriv("aes-256-cbc", new Uint8Array(32), new Uint8Array(16));
  const expected = [Array.from(Buffer.concat([cipher.update(counters), cipher.final()]).subarray(15, 52)),
    Array.from(Buffer.concat([cbc.update(new Uint8Array(29)), cbc.final()])), Array(29).fill(0), Array.from(Buffer.from("4ef997456198dd78", "hex"))];
  const result = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "aes"} : {}), outdir: "/memory/aes",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {Uint8Array, ArrayBuffer, WebAssembly, atob, aes: undefined as {results: number[][]} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    expect(Array.from(context.aes!.results, bytes => Array.from(bytes))).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {fetch() { return Response.json(api.results); }};')});
    try { expect(await (await runtime.dispatchFetch("https://aes.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it.each(["browser", "workerd"] as const)("derives PBKDF2 keys through Rust WASM in %s", async condition => {
  const contents = `import {RustHash} from "safe-bash-checksum-engine";
    export async function result() {
      const password = new Uint8Array(129).fill(173), salt = new Uint8Array(129).fill(29);
      const sync = RustHash.pbkdf2("sha512", password, salt, 17, 129);
      const [key, cancelled] = await Promise.all([
        RustHash.pbkdf2Async("sha512", password, salt, 513, 129, new AbortController().signal),
        (async () => {
          const controller = new AbortController(), reason = new Error("cancel PBKDF2");
          const timer = setTimeout(() => controller.abort(reason), 0);
          try { await RustHash.pbkdf2Async("sha1", password, salt, Number.MAX_SAFE_INTEGER, 32, controller.signal); return false; }
          catch (error) { return error === reason; }
          finally { clearTimeout(timer); }
        })()
      ]);
      return [Array.from(sync), Array.from(key), cancelled];
    }`;
  const expected = [...[17, 513].map(iterations => Array.from(pbkdf2Sync(new Uint8Array(129).fill(173), new Uint8Array(129).fill(29), iterations, 129, "sha512"))), true];
  const result = await build({stdin: {contents, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "keys"} : {}), outdir: "/memory/pbkdf2",
    loader: {".wasm": "copy"}, write: false});
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController, setTimeout, clearTimeout,
      keys: undefined as {result(): Promise<unknown>} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    expect(await context.keys!.result()).toEqual(expected);
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {async fetch() { return Response.json(await api.result()); }};')});
    try { expect(await (await runtime.dispatchFetch("https://pbkdf2.test")).json()).toEqual(expected); }
    finally { await runtime.dispose(); }
  }
});

it("runs numeric checksum commands in a browser", async () => {
  const result = await build({stdin: {contents: numericSource, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["browser"], format: "iife", globalName: "checksums", write: false});
  const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController,
    checksums: undefined as {results: string[]} | undefined};
  runInNewContext(result.outputFiles![0]!.text, context);
  expect(Array.from(context.checksums!.results)).toEqual(numericExpected);
});

it("runs numeric checksum commands with precompiled WASM in Workerd", async () => {
  const result = await build({stdin: {contents: numericSource, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/checksum",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(result, 'export default {fetch() { return Response.json(api.results); }};')});
  try {
    const response = await runtime.dispatchFetch("https://checksum.test");
    expect(await response.json()).toEqual(numericExpected);
  } finally { await runtime.dispose(); }
});

it.each(["md5", "sha1", "sha256"])("removes unused %s imports without initializing WASM", async name => {
  const result = await build({stdin: {contents: `import {${name}} from "safe-bash-checksum-engine/${name}"; export const answer = 42;`, resolveDir: path.resolve("packages/safe-bash")},
    bundle: true, platform: "browser", format: "esm", write: false});
  expect(result.outputFiles![0]!.text).not.toContain("WebAssembly");
  expect(result.outputFiles![0]!.text.length).toBeLessThan(150);
});

it("hashes in a browser without Node builtins or network loading", async () => {
  const result = await build({stdin: {contents: variantsSource, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["browser"], format: "iife", globalName: "hashes", write: false});
  const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortController, AbortSignal,
    hashes: undefined as Record<string, (bytes: Uint8Array) => Uint8Array> | undefined};
  runInNewContext(result.outputFiles![0]!.text, context);
  for (const name of ["md5", "sha1", "sha256", "sha512_224", "sha512_256", "ripemd160"]) {
    const input = new Uint8Array(131073).fill(7);
    expect(Buffer.from(context.hashes![name]!(input))).toEqual(createHash(name.replace("_", "-")).update(input).digest());
  }
});

it("hashes with precompiled WASM in Workerd", async () => {
  const result = await build({stdin: {contents: variantsSource, resolveDir: path.resolve("packages/safe-bash")}, bundle: true,
    platform: "browser", conditions: ["workerd"], format: "esm", outdir: "/memory/checksum",
    loader: {".wasm": "copy"}, write: false});
  const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
    ...workerdBundle(result, 'export default {fetch() { return Response.json(["md5", "sha1", "sha256", "sha512_224", "sha512_256", "ripemd160"].map(name => Array.from(api[name](new TextEncoder().encode("abc")), b => b.toString(16).padStart(2, "0")).join(""))); }};')});
  try {
    const response = await runtime.dispatchFetch("https://checksum.test");
    expect(await response.json()).toEqual(["md5", "sha1", "sha256", "sha512-224", "sha512-256", "ripemd160"].map(name => createHash(name).update("abc").digest("hex")));
  } finally { await runtime.dispose(); }
});

it("keeps the shared shell checksum loader conditional after bundling", async () => {
  const directory = installedPackage("safe-bash-checksum-engine");
  const manifest = JSON.parse(readFileSync(path.join(directory, "package.json"), "utf8"));
  const result = await build({ bundle: true, write: false, metafile: true, platform: "browser", format: "esm",
    external: ["#checksum-wasm"], outfile: "/memory/checksum.js",
    stdin: {contents: source, resolveDir: path.resolve("packages/safe-bash")}});
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{path: "#checksum-wasm", kind: "import-statement", external: true}]);
  expect(manifest.imports["#checksum-wasm"]).toMatchObject({ default: "./dist/module.js", workerd: "./dist/module.workerd.js" });
  for (const target of ["./dist/module.js", "./dist/module.workerd.js"]) expect(existsSync(path.join(directory, target))).toBe(true);
});
