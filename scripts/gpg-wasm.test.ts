import {runInNewContext} from "node:vm";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect, it} from "vitest";
import {readFileSync, existsSync} from "node:fs";
import {workerdBundle} from "./workerd-bundle.fixture.js";

const rows = readFileSync(new URL("../packages/safe-bash-command-gpg/tests/openpgp.txt", import.meta.url), "utf8")
  .trim().split("\n").filter(line => !line.startsWith("#")).map(line => line.split(" "));
const recipient = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-gpg/tests/recipient.json", import.meta.url), "utf8")) as {secret: string; message: string; plaintext: string};
const formats = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-gpg/tests/formats.json", import.meta.url), "utf8")) as {cases: {public: string; signature: string; payload: string}[]};
const source = `
import {certify, sign, readCertificates, verifyMessage, importSecretKey, decryptMessage} from "./packages/safe-bash-command-gpg/src/openpgp.ts";
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
export async function run() {
  const results = [];
  for (const fields of ${JSON.stringify(rows)}) {
    const bytes = index => Uint8Array.from(fields[index].match(/../g), byte => parseInt(byte, 16));
    const uid = new TextDecoder("utf-8", {ignoreBOM: true}).decode(bytes(0)), time = Number(fields[1]);
    const generated = await certify(uid, bytes(3), bytes(2), time);
    const [cert] = await readCertificates(bytes(5));
    const signature = await sign(0, bytes(4), time + 1, bytes(2), bytes(6));
    const verified = await verifyMessage(bytes(7), bytes(4), bytes(3), bytes(6));
    const invalid = await verifyMessage(bytes(7), bytes(4), bytes(3), new Uint8Array());
    results.push([hex(generated.fp), hex(generated.bytes), hex(signature), cert.uid, cert.created, cert.certified, verified.time, invalid === undefined]);
  }
  const decode = hex => Uint8Array.from(hex.match(/../g), byte => parseInt(byte, 16));
  const key = importSecretKey(decode(${JSON.stringify(recipient.secret)}));
  results.push(new TextDecoder().decode(decryptMessage(key.certificate, key.secret, decode(${JSON.stringify(recipient.message)}), 1024)));
  key.seed.fill(0); key.secret.fill(0);
  for (const row of ${JSON.stringify(formats.cases)}) {
    const [cert] = await readCertificates(decode(row.public));
    const verified = await Promise.all(cert.signers.map(s => verifyMessage(decode(row.signature), s.fp, s.publicKey, decode(row.payload))));
    results.push(verified.some(Boolean));
  }
  return results;
}`;

it.each(["browser", "workerd"] as const)("shares OpenPGP packet processing in %s", async condition => {
  const bundle = await build({stdin: {contents: source, resolveDir: process.cwd()}, bundle: true,
    platform: "browser", conditions: [condition], write: false, outdir: "/memory/gpg",
    loader: {".wasm": "copy"}, format: condition === "browser" ? "iife" : "esm",
    ...(condition === "browser" ? {globalName: "gpg"} : {})});
  let results: unknown;
  if (condition === "browser") {
    const context = {TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, WebAssembly, atob, AbortSignal, AbortController, setTimeout, clearTimeout,
      gpg: undefined as {run(): Promise<unknown>} | undefined};
    runInNewContext(bundle.outputFiles![0]!.text, context);
    results = JSON.parse(JSON.stringify(await context.gpg!.run()));
  } else {
    const runtime = new Miniflare({compatibilityDate: "2026-07-01", cf: false,
      ...workerdBundle(bundle, 'export default {async fetch() {return Response.json(await api.run());}};')});
    try {results = await (await runtime.dispatchFetch("https://gpg.test")).json();}
    finally {await runtime.dispose();}
  }
  expect(results).toEqual([...rows.map(row => [row[4], row[5], row[7], Buffer.from(row[0]!, "hex").toString(), Number(row[1]), Number(row[1]), Number(row[1]) + 1, true]), recipient.plaintext, ...formats.cases.map(() => true)]);
});

it("keeps the OpenPGP Wasm loader conditional in the command package", async () => {
  const options = {bundle: true, platform: "browser" as const, format: "esm" as const, write: false, metafile: true, external: ["#gpg-wasm", "@poe-code/safe-fs", "@poe-code/safe-fs/*"]};
  const bundle = await build({...options, entryPoints: undefined, outdir: undefined,
    outfile: "/memory/gpg.js", splitting: false,
    stdin: {contents: source, resolveDir: process.cwd()}});
  expect(new Set(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports)))
    .toEqual(new Set([{path: "#gpg-wasm", kind: "import-statement", external: true},
      {path: "@poe-code/safe-fs/runtime-core", kind: "import-statement", external: true},
      {path: "@poe-code/safe-fs/contracts", kind: "import-statement", external: true}]));
  const manifest = JSON.parse(readFileSync(new URL("../packages/safe-bash-command-gpg/package.json", import.meta.url), "utf8"));
  expect(manifest.imports["#gpg-wasm"]).toEqual({workerd: "./dist/module.workerd.js", browser: "./dist/module.js", node: "./dist/module.node.js", default: "./dist/module.js"});
  for (const target of Object.values(manifest.imports["#gpg-wasm"]) as string[])
    expect(existsSync(new URL("../packages/safe-bash-command-gpg/" + target, import.meta.url))).toBe(true);
});
