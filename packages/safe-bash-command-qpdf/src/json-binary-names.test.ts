import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictGet, dictSet, type PdfCosDict } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Native qpdf 11.9: invalid UTF-8 uses n:/ plus canonical PDF byte escapes.
const cases: [string, string][] = [
  ["706c61696e", "/plain"], ["6c6567616379e9", "n:/legacy#e9"],
  ["62797465738081feff", "n:/bytes#80#81#fe#ff"], ["76616c6964c3a9", "/validé"],
  ["636f6e74726f6c7f", "/control\u007f"], ["6861736823207370616365", "/hash# space"],
  ["4b80", "n:/K#80"], ["4b81", "n:/K#81"], ["4befbfbd", "/K�"],
  ["efbbbf424f4d", "/\ufeffBOM"], ["f09f9880", "/😀"], ["c080", "n:/#c0#80"],
  ["eda080", "n:/#ed#a0#80"], ["f4908080", "n:/#f4#90#80#80"],
  ["23202f80", "n:/#23#20#2f#80"]
];
for (let byte = 1; byte < 256; byte++) cases.push([`62${byte.toString(16).padStart(2, "0")}`,
  byte < 128 ? `/b${String.fromCharCode(byte)}` : `n:/b#${byte.toString(16).padStart(2, "0")}`]);
const name = (hex: string) => { const bytes = Buffer.from(hex, "hex"); return cosName(new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes), bytes); };

async function run(route: string, args: string[], files: Map<string, Uint8Array>) {
  if (route === "sync") return runQpdfCliSync(args, files);
  if (route === "async") return runQpdfCli(args, files);
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await mkdirFusePath(fs, "/scratch");
  for (const [path, bytes] of files) await writeFuseFile(fs, `/${path}`, bytes);
  const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
  for (const entry of await readFuseDirectory(fs, "/")) {
    const path = new TextDecoder().decode(entry.name);
    if (path !== "scratch") files.set(path, await readFuseFile(fs, `/${path}`));
  }
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

for (const route of ["sync", "retained"]) it(`exports and roundtrips every nonzero byte without name collisions (${route})`, async () => {
  const doc = PdfDocument.create(); doc.addPage();
  const root = doc.cos.resolveDict(doc.cos.rootRef)!;
  dictSet(root, "Names", cosArray(cases.map(([hex]) => name(hex))));
  dictSet(root, "Wide", cosDict(cases.map(([hex], index) => ({ key: name(hex), value: cosNumber(index) }))));
  dictSet(root, "Small", cosDict([
    { key: name("4b80"), value: cosNumber(1) }, { key: name("4b81"), value: cosNumber(2) },
    { key: name("4befbfbd"), value: cosNumber(3) }, { key: cosName("ascii"), value: cosNumber(4) }
  ]));
  const files = new Map([["in.pdf", doc.save()]]);
  const exported = await run(route, ["--json=2", "--json-key=qpdf", "--json-stream-data=inline", "in.pdf"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const json = JSON.parse(exported.stdout), catalog = json.qpdf[1][`obj:${doc.cos.rootRef.objectNumber} 0 R`].value;
  assert.deepEqual(catalog["/Names"], cases.map(([, token]) => token));
  assert.deepEqual(catalog["/Wide"], Object.fromEntries(cases.map(([, token], index) => [token, index])));
  assert.deepEqual(catalog["/Small"], { "n:/K#80": 1, "n:/K#81": 2, "/K�": 3, "/ascii": 4 });
  files.set("in.json", new TextEncoder().encode(exported.stdout));
  const restored = await run(route, ["--json-input", "in.json", "out.pdf"], files);
  assert.equal(restored.exitCode, 0, restored.stderr);
  const loaded = PdfDocument.load(files.get("out.pdf")!), actual = loaded.cos.resolveDict(loaded.cos.rootRef)!;
  const values = dictGet(actual, "Names"); assert.equal(values?.kind, "array");
  if (values?.kind === "array") assert.deepEqual(values.items.map(value => value.kind === "name" && Buffer.from(value.rawBytes).toString("hex")), cases.map(([hex]) => hex));
  for (const key of ["Wide", "Small"]) {
    const dictionary = dictGet(actual, key) as PdfCosDict, original = dictGet(root, key) as PdfCosDict;
    assert.deepEqual(dictionary.entries.map(entry => [Buffer.from(entry.key.rawBytes).toString("hex"), entry.value.kind === "number" && entry.value.value]), original.entries.map(entry => [Buffer.from(entry.key.rawBytes).toString("hex"), entry.value.kind === "number" && entry.value.value]));
  }
  const checked = await run(route, ["--check", "out.pdf"], files);
  assert.equal(checked.exitCode, 0, checked.stderr);
});

for (const route of ["sync", "async", "retained"]) it(`imports independent native name syntax for keys and values (${route})`, async () => {
  const input = { qpdf: [{ jsonversion: 2, pdfversion: "1.7" }, {
    "obj:1 0 R": { value: { "/Type": "/Catalog", "/Pages": "2 0 R", "/Names": {
      "n:/K#80": "n:/legacy#e9", "n:/K#81": "n:/bytes#80#81#fe#ff", "/K�": "/hash# space",
      "n:/same#23#20#c3#a9": 0, "/same# é": 4 } } },
    "obj:2 0 R": { value: { "/Type": "/Pages", "/Count": 0, "/Kids": [] } },
    trailer: { value: { "/Root": "1 0 R" } }
  }] };
  const files = new Map([["in.json", new TextEncoder().encode(JSON.stringify(input))]]);
  const result = await run(route, ["--json-input", "in.json", "out.pdf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const doc = PdfDocument.load(files.get("out.pdf")!), dictionary = dictGet(doc.cos.resolveDict(doc.cos.rootRef)!, "Names") as PdfCosDict;
  assert.deepEqual(dictionary.entries.map(({ key, value }) => [Buffer.from(key.rawBytes).toString("hex"),
    value.kind === "name" ? Buffer.from(value.rawBytes).toString("hex") : value.kind === "number" ? value.value : null]), [
    ["4b80", "6c6567616379e9"], ["4b81", "62797465738081feff"], ["4befbfbd", "6861736823207370616365"], ["73616d652320c3a9", 4]
  ]);
});

it("imports recorded qpdf 11.9 JSON without changing name bytes", async () => {
  const files = new Map([["native.json", readFileSync(new URL("./fixtures/json-binary-names.native.json", import.meta.url)) as Uint8Array]]);
  const result = await run("retained", ["--json-input", "native.json", "out.pdf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const doc = PdfDocument.load(files.get("out.pdf")!), root = doc.cos.resolveDict(doc.cos.rootRef)!;
  const values = dictGet(root, "QA names"); assert.equal(values?.kind, "array");
  if (values?.kind === "array") assert.deepEqual(values.items.map(value => value.kind === "name" && Buffer.from(value.rawBytes).toString("hex")), cases.slice(0, 6).map(([hex]) => hex));
  const exported = await run("retained", ["--json=2", "--json-key=qpdf", "out.pdf"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const actual = JSON.parse(exported.stdout).qpdf[1][`obj:${doc.cos.rootRef.objectNumber} 0 R`].value;
  const expected = JSON.parse(new TextDecoder().decode(files.get("native.json"))).qpdf[1]["obj:1 0 R"].value;
  assert.deepEqual(actual["/QA names"], expected["/QA names"]);
  assert.deepEqual(actual["/QA keys"], expected["/QA keys"]);
});
