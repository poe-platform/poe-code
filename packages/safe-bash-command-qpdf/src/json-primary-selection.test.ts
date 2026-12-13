import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Exact input and JSON exported by native QPDF 12.4.2 with inline stream data.
const input = new Uint8Array(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-json-primary.json", import.meta.url)));
const binary = new Uint8Array(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-json-primary.pdf", import.meta.url)));
const update = new TextEncoder().encode(JSON.stringify({ objects: {
  "obj:1 0 R": { value: { "/Type": "/Catalog", "/Pages": "2 0 R", "/Lang": "u:en-US" } },
  "obj:2 0 R": { value: { "/Type": "/Pages", "/Count": 2, "/Kids": ["5 0 R", "7 0 R"] } },
  "obj:3 0 R": { value: { "/Title": "u:Imported primary" } },
  "obj:7 0 R": { value: { "/Type": "/Page", "/Parent": "2 0 R", "/MediaBox": [0, 0, 300, 400], "/Contents": "4 0 R", "/Resources": { "/Font": { "/F1": "6 0 R" } } } },
} }));
const keep = new TextEncoder().encode("KEEP");
const cases: { name: string; args: string[]; widths: number[]; updated?: boolean; invalid?: boolean }[] = [
  { name: "JSON import", args: ["--json-input", "in.json"], widths: [200] },
  { name: "JSON duplication", args: ["--json-input", "in.json", "--pages", ".", "1,1", "--"], widths: [200, 200] },
  { name: "binary duplication", args: ["in.pdf", "--pages", ".", "1,1", "--"], widths: [200, 200] },
  ...["in.json", "in.pdf"].flatMap(file => [
    { name: `${file} updated reordered primary`, args: [...(file.endsWith("json") ? ["--json-input"] : []), file, "--update-from-json=update.json", "--pages", ".", "2,1,2", "--"], widths: [300, 200, 300], updated: true },
    { name: `${file} updated named primary`, args: [...(file.endsWith("json") ? ["--json-input"] : []), file, "--update-from-json=update.json", "--pages", file, "2,1", "--"], widths: [300, 200], updated: true },
  ]),
  { name: "secondary then primary", args: ["--json-input", "in.json", "--update-from-json=update.json", "--pages", ".", "2", "in.pdf", "1", ".", "1", "--"], widths: [300, 200, 200], updated: true },
  { name: "collated primary", args: ["--json-input", "in.json", "--update-from-json=update.json", "--collate", "--pages", ".", "2,1", "in.pdf", "1,1", "--"], widths: [300, 200, 200, 200], updated: true },
  { name: "malformed JSON", args: ["--json-input", "bad", "--pages", ".", "1", "--"], widths: [], invalid: true },
  { name: "malformed secondary", args: ["--json-input", "in.json", "--pages", ".", "1", "bad", "1", "--"], widths: [], invalid: true },
];
for (const route of ["retained", "buffered", "sync"]) for (const fixture of cases) it(`${route}: selects ${fixture.name} with streams and primary metadata`, async () => {
  const originals = new Map([["in.json", input], ["in.pdf", binary], ["update.json", update], ["bad", new TextEncoder().encode("broken")]]);
  const files = new Map<string, Uint8Array>([...originals, ["out.pdf", keep]]);
  const args = [...fixture.args, "out.pdf"];
  let result;
  if (route === "retained") {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch");
      for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
      const namespace = await readFuseDirectory(fs, "/");
      const stderr: Uint8Array[] = [];
      result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { stderr.push(bytes); } } });
      result = { ...result, stderr: Buffer.concat(stderr).toString() };
      for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      assert.deepEqual(await readFuseDirectory(fs, "/"), namespace);
    } finally { await fs.destroy(); }
  } else result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
  for (const [name, bytes] of originals) assert.deepEqual(files.get(name), bytes);
  assert.equal(result.exitCode, fixture.invalid ? 2 : 0, result.stderr);
  if (fixture.invalid) { assert.deepEqual(files.get("out.pdf"), keep); return; }
  assert.equal(result.stderr, "");
  const output = PdfDocument.load(files.get("out.pdf")!);
  assert.deepEqual(Array.from({ length: output.pageCount }, (_, index) => output.getPage(index).getSize().width), fixture.widths);
  for (let index = 0; index < output.pageCount; index++) {
    assert.equal(output.getPage(index).extractText().trim(), "Round trip");
    assert.deepEqual(output.getPage(index).getRawContentStream(), PdfDocument.load(binary).getPage(0).getRawContentStream());
  }
  if (fixture.updated) {
    assert.equal(output.getMetadata().title, "Imported primary");
    const language = dictGet(output.cos.resolveDict(output.cos.rootRef)!, "Lang");
    assert.ok(language?.kind === "string");
    assert.equal(new TextDecoder().decode(language.bytes), "en-US");
  }
});

for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) it(`retained: JSON primary selection enforces ${limit} and cleans up`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/in.json", input); await writeFuseFile(fs, "/out.pdf", keep);
    await assert.rejects(async () => createQpdfCommand({ limits: { [limit]: 100 } }).execute({ command: "qpdf", args: ["--json-input", "in.json", "--pages", ".", "1,1", "--", "out.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } }), /limit/i);
    assert.deepEqual(await readFuseFile(fs, "/in.json"), input);
    assert.deepEqual(await readFuseFile(fs, "/out.pdf"), keep);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  } finally { await fs.destroy(); }
});
