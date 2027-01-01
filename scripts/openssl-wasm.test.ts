import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {generateKeyPairSync, sign, verify, webcrypto, X509Certificate} from "node:crypto";
import {runInNewContext} from "node:vm";
import {expect, it} from "vitest";
import {readFileSync, existsSync} from "node:fs";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const commands = [
  ["genpkey", "-algorithm", "ED448"],
  ["genpkey", "-algorithm", "DH", "-pkeyopt", "group:ffdhe2048"],
  ["genpkey", "-genparam", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:prime256v1"],
  ["dgst", "-shake128", "-xoflen", "7", "-c"],
  ["dgst", "-sha3-256", "-mac", "HMAC", "-macopt", "key:secret"],
  ["passwd", "-aixmd5", "-salt", "salt", "password"],
  ["dgst", "-sha512"],
  ["dgst", "-sha384", "-hmac", "key".repeat(50)],
  ["passwd", "-1", "-salt", "salt", "password"],
  ["passwd", "-6", "-salt", "rounds=1000$salt", "password"],
  ["enc", "-aes-256-cbc", "-nosalt", "-k", "password", "-a", "-A"],
  ["req", "-new", "-newkey", "ed25519", "-subj", "/CN=portable-request", "-verify", "-noout"],
  ["req", "-new", "-x509", "-newkey", "ec:secp521r1", "-subj", "/CN=portable.test", "-days", "2", "-addext", "subjectAltName=DNS:portable.test"],
];
// Native OpenSSL 3, with stdin "abc".
const expected = [
  expect.stringContaining("-----BEGIN PRIVATE KEY-----"),
  expect.stringContaining("-----BEGIN PRIVATE KEY-----"),
  "-----BEGIN EC PARAMETERS-----\nBggqhkjOPQMBBw==\n-----END EC PARAMETERS-----\n",
  "SHAKE-128(stdin)= 58:81:09:2d:d8:18:bf\n",
  "SHA3-256(stdin)= 7d3e435793ec9a27591d8f71cd29fae97161bebfccb46b83153a953cc406e5ee\n",
  "salt$uAXZ0qUl5JrljFjP4vJfi1\n",
  "SHA2-512(stdin)= ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f\n",
  "SHA2-384(stdin)= 53dbbbfbb629d3a9ff531d65e6e72dab4553998d2752698cfa53db525355e697422cc4ad9c8814424b40f07214b4f9bc\n",
  "$1$salt$qJH7.N4xYta3aEG/dfqo/0\n",
  "$6$rounds=1000$salt$O0nhCLTaysO7YRx7RhswA9LUudDbe8n/29Fg0mCv48MlTSygeX82/gn5a5m7.zIERei.MTm0LX6AbQbQLYGS5.\n",
  "9hutjDzui/Mkow4qTTvuxQ==",
  "",
  expect.stringContaining("-----BEGIN CERTIFICATE-----"),
];
const source = `
import {createOpensslCommand} from "./packages/safe-bash-command-openssl/dist/index.js";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
export async function run() {
  const results = [];
  for (const args of ${JSON.stringify(commands)}) {
    let stdout = "", stderr = "";
    const result = await createOpensslCommand().execute({
      command: "openssl", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
      signal: new AbortController().signal,
      stdin: (async function* () { yield new TextEncoder().encode("abc"); })(),
      stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }},
    });
    if (result.exitCode !== 0) throw new Error(stderr);
    results.push(stdout);
  }
  return results;
}`;

it.each(["browser", "workerd"] as const)("OpenSSL reuses Rust crypto and certificate encoding in %s", async condition => {
  const result = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {}), outdir: "/memory/openssl",
    loader: {".wasm": "copy"}, write: false, metafile: true});
  const inputs = Object.values(result.metafile!.outputs).flatMap(output =>
    Object.entries(output.inputs).filter(([, input]) => input.bytesInOutput > 0).map(([name]) => name));
  expect(inputs.some(name => name.includes("safe-bash-checksum-engine/dist/hash.js"))).toBe(true);
  expect(inputs.some(name => name.endsWith("/@noble/hashes/legacy.js") || name.endsWith("/@noble/hashes/sha2.js"))).toBe(false);
  let results: string[];
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, btoa,
      AbortSignal, AbortController, setTimeout, clearTimeout, crypto: webcrypto,
      openssl: undefined as {run(): Promise<string[]>} | undefined};
    runInNewContext(result.outputFiles![0]!.text, context);
    results = Array.from(await context.openssl!.run());
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(result, 'export default {async fetch() { return Response.json(await api.run()); }};')});
    try {
      const response = await runtime.dispatchFetch("https://openssl.test");
      results = await response.json();
    } finally { await runtime.dispose(); }
  }
  expect(results).toEqual(expected);
  const certificate = new X509Certificate(results.at(-1)!);
  expect(certificate.verify(certificate.publicKey)).toBe(true);
  expect(certificate.subjectAltName).toBe("DNS:portable.test");
  expect(Date.parse(certificate.validTo) - Date.parse(certificate.validFrom)).toBe(2 * 86400000);
});

const signatureSource = 'export {RustSigningKey} from "./packages/safe-bash-command-openssl/src/signatures.ts";';

it("keeps the OpenSSL Wasm loader conditional in the command package", async () => {
  const options = {bundle: true, platform: "browser" as const, format: "esm" as const, write: false, metafile: true, external: ["#openssl-wasm"]};
  const bundle = await build({...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/openssl.js", splitting: false,
    stdin: {contents: signatureSource, resolveDir: process.cwd()}});
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports))
    .toEqual([{path: "#openssl-wasm", kind: "import-statement", external: true}]);
  const manifest = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-openssl/package.json", import.meta.url), "utf8"));
  expect(manifest.imports["#openssl-wasm"]).toEqual({workerd: "./dist/module.workerd.js", browser: "./dist/module.js", node: "./dist/module.node.js", default: "./dist/module.js"});
  for (const target of Object.values(manifest.imports["#openssl-wasm"]) as string[])
    expect(existsSync(new URL("../packages/safe-bash-command-openssl/" + target, import.meta.url))).toBe(true);
});

it.each(["browser", "workerd"])("signs and verifies with shared Rust in %s", async condition => {
  const {privateKey, publicKey} = generateKeyPairSync("rsa", {modulusLength: 1024});
  const message = Buffer.from("portable signed message\0\xff");
  const contents = `import {RustSigningKey, normalizeKey} from './packages/safe-bash-command-openssl/src/signatures.ts';
    export function result() {
      const message = Uint8Array.from(${JSON.stringify([...message])});
      const key = Uint8Array.from(${JSON.stringify([...privateKey.export({format: "der", type: "pkcs8"})])});
      const publicKey = Uint8Array.from(${JSON.stringify([...publicKey.export({format: "der", type: "spki"})])});
      const signature = Uint8Array.from(${JSON.stringify([...sign("md5", message, privateKey)])});
      const signer = new RustSigningKey(key, false), verifier = new RustSigningKey(publicKey, true);
      try {
        const controls = ['rsa_padding_mode:oaep', 'rsa_oaep_md:sha256', 'rsa_mgf1_md:sha1', 'rsa_oaep_label:00ff'];
        const sealed = verifier.operation('encrypt', message, controls);
        const pssControls = ['rawin:1', 'digest:sha256', 'rsa_padding_mode:pss', 'rsa_mgf1_md:sha384'];
        const pss = signer.operation('sign', message, pssControls);
        return {decrypted: Array.from(signer.operation('decrypt', sealed, controls)),
        pssVerified: verifier.operation('verify', message, pssControls, pss), normalized: Array.from(normalizeKey(Uint8Array.from(${JSON.stringify([...privateKey.export({format: "der", type: "pkcs1"})])}), false).bytes),
        signature: Array.from(signer.execute(message, 'md5')),
        verified: verifier.execute(message, 'md5', signature)}; }
      finally {signer.close(); verifier.close();}
    }`;
  const bundle = await build({stdin: {contents, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false,
    format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {outdir: "/memory/openssl", loader: {".wasm": "copy" as const}})});
  let result: {signature: number[]; verified: boolean; normalized: number[]; decrypted: number[]; pssVerified: boolean};
  if (condition === "browser") {
    const context = {Uint8Array, TextEncoder, TextDecoder, atob, crypto: webcrypto,
      openssl: undefined as {result(): typeof result} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = context.openssl!.result();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {fetch() {return Response.json(api.result());}};')});
    try {result = await (await runtime.dispatchFetch("https://openssl.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(result.verified).toBe(true);
  expect(result.pssVerified).toBe(true);
  expect(Buffer.from(result.decrypted)).toEqual(message);
  expect(Buffer.from(result.normalized)).toEqual(privateKey.export({format: "der", type: "pkcs8"}));
  expect(verify("md5", message, publicKey, Uint8Array.from(result.signature))).toBe(true);
});

it.each(["browser", "workerd"] as const)("runs extended enc ciphers in %s", async condition => {
  const contents = `import {createOpensslCommand} from './packages/safe-bash-command-openssl/src/index.ts';
    import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
    export async function run() {
      let stdout = '', stderr = '';
      const result = await createOpensslCommand().execute({command: 'openssl',
        args: ['enc', '-aria-192-cbc', '-K', '000102030405060708090a0b0c0d0e0f1011121314151617', '-iv', 'ffffffffffffffffffffffffffffffff', '-a', '-A'],
        fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: (async function* () { yield Uint8Array.from({length: 33}, (_, i) => i); })(),
        stdout: {async write(bytes) { stdout += new TextDecoder().decode(bytes); }},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }} });
      return {exitCode: result.exitCode, stdout, stderr};
    }`;
  const bundle = await build({stdin: {contents, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false,
    format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "openssl"} : {outdir: "/memory/openssl", loader: {".wasm": "copy" as const}})});
  let result: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob,
      AbortSignal, AbortController, setTimeout, clearTimeout, crypto: webcrypto,
      openssl: undefined as {run(): Promise<unknown>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    result = await context.openssl!.run();
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.run());}};')});
    try { result = await (await runtime.dispatchFetch("https://openssl.test")).json(); }
    finally { await runtime.dispose(); }
  }
  const fixture = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-openssl/src/enc-ciphers.json", import.meta.url), "utf8"))
    .find((row: {cipher: string}) => row.cipher === "aria-192-cbc");
  expect(result).toEqual({exitCode: 0, stdout: Buffer.from(fixture.ciphertext, "hex").toString("base64"), stderr: ""});
});
