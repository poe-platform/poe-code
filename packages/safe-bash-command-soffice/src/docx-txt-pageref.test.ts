import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-txt-pageref.json" with {type: "json"};

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", {ignoreBOM: true}).decode(bytes);
const encode = (value: string) => new TextEncoder().encode(value);
const fixture = (path: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${path}`, import.meta.url)));
function edit(source: Uint8Array, transform: (xml: string) => string) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", encode(transform(decode(entries.get("word/document.xml")!))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(source: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.txt"]);
    return await readFuseFile(fs, "/output/input.txt");
  } finally {await fs.destroy();}
}

for (const expected of reference.cases) it(`matches recorded TXT bookmark fields (${expected.id})`, async () => {
  const source = fixture(expected.input);
  assert.equal(createHash("sha256").update(source).digest("hex"), expected.sourceSha256);
  const output = await convert(source);
  assert.equal(decode(output), expected.text);
  assert.equal(createHash("sha256").update(output).digest("hex"), expected.outputSha256);
});

for (const id of ["simple-target-later", "complex-target-later"]) {
  it(`evaluates empty and split TXT PAGEREF caches once (${id})`, async () => {
    for (const cache of ["", '7</w:t></w:r><w:r><w:t>7']) {
      const source = edit(fixture(`docx-odt-pageref/${id}.docx`), xml => xml.replace(">77</w:t>", `>${cache}</w:t>`));
      assert.equal(decode(await convert(source)), reference.cases[6]!.text);
    }
  });
}

it("resolves missing complex TXT PAGEREF targets", async () => {
  const source = edit(fixture("docx-odt-pageref/complex-target-later.docx"), xml => xml.replace("PAGEREF Topic", "PAGEREF Missing"));
  assert.equal(decode(await convert(source)), reference.cases[15]!.text);
});

it("preserves REF caches beside a resolved PAGEREF, including missing targets", async () => {
  const source = edit(fixture("docx-odt-pageref/simple-target-later.docx"), xml => xml.replace("</w:fldSimple>",
    '</w:fldSimple><w:fldSimple w:instr="REF Topic"><w:r><w:t xml:space="preserve"> Old reference</w:t></w:r></w:fldSimple><w:fldSimple w:instr="REF Missing"><w:r><w:t xml:space="preserve"> Old missing</w:t></w:r></w:fldSimple>'));
  assert.equal(decode(await convert(source)), reference.cases[6]!.text.replace("8 End.", "8 Old reference Old missing End."));
});

for (const story of ["header", "footer"]) it(`excludes ${story} fields when body PAGEREF requires layout`, async () => {
  const source = edit(fixture(`docx-odt-story-pageref/${story}-pageref-simple-target-later.docx`), xml => xml.replace('</w:p>',
    '<w:fldSimple w:instr="PAGEREF Topic"><w:r><w:t>77</w:t></w:r></w:fldSimple></w:p>'));
  assert.equal(decode(await convert(source)), "\ufeffBody page 1.8\nBefore target Target phrase after target.\n");
});

it("uses the target's displayed page format in TXT", async () => {
  const source = edit(fixture("docx-odt-pageref/simple-target-later.docx"), xml => xml.replace('w:fmt="decimal"', 'w:fmt="upperRoman"')
    .replace('w:instr="PAGEREF Topic"', 'w:instr="PAGEREF &quot;Topic&quot; \\h \\* MERGEFORMAT"'));
  assert.equal(decode(await convert(source)), reference.cases[6]!.text.replace("8 End.", "VIII End."));
});

it("resolves a TXT PAGEREF target moved by natural pagination", async () => {
  const source = edit(fixture("docx-odt-pageref/simple-target-later.docx"), xml => xml.replace('w:h="15840"', 'w:h="2880"')
    .replace('w:top="1440" w:bottom="1440"', 'w:top="360" w:bottom="360"')
    .replace('<w:p><w:pPr><w:pageBreakBefore /></w:pPr>', '<w:p><w:r><w:t>Middle paragraph.</w:t></w:r></w:p>'.repeat(18) + '<w:p>'));
  assert.equal(decode(await convert(source)), "\ufeffReference: 9 End.\n" + "Middle paragraph.\n".repeat(18) + "Before target Target phrase after target.\n");
});

it("keeps unsupported TXT PAGEREF switches opaque", async () => {
  const source = edit(fixture("docx-odt-pageref/simple-target-later.docx"), xml => xml.replace('w:instr="PAGEREF Topic"', 'w:instr="PAGEREF Topic \\p"'));
  assert.equal(decode(await convert(source)), reference.cases[6]!.text.replace("8 End.", "77 End."));
});

for (const route of ["bytes", "file"]) it(`resolves TXT PAGEREF through the ${route} API`, async () => {
  const source = fixture("docx-odt-pageref/simple-target-later.docx"), args = ["--convert-to", "txt", "/input.docx"];
  if (route === "bytes") {
    const files = new Map([["/input.docx", source.slice()]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(decode(files.get("/input.txt")!), reference.cases[6]!.text);
    assert.deepEqual(files.get("/input.docx"), source);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.equal(decode(await readFuseFile(fs, "/input.txt")), reference.cases[6]!.text);
  } finally {await fs.destroy();}
});

for (const mode of ["cancel layout", "cancel publication", "publish failure", "output limit"] as const)
it(`keeps TXT PAGEREF output atomic and releases storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const source = fixture("docx-odt-pageref/simple-target-later.docx"), saved = encode("previous TXT"), failure = new Error(mode);
  let layout = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("/Type /Page")) {
      layout = true;
      if (mode === "cancel layout") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (mode === "publish failure") throw failure;
      if (mode === "cancel publication") controller.abort(failure);
      return fs.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.txt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "txt", "/input.docx"], {
      filesystem: backing, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(layout);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await fs.destroy();}
});
