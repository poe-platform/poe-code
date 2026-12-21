import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/docx-note-nbsp-portions.json" with {type: "json"};

function fixture(sample: typeof samples[number], split = false, text = `Before HH${sample.mode === "nbsp" ? "\u00a0" : " "}HH after`, paragraph = "") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = `<w:rFonts w:ascii="${sample.font}" w:hAnsi="${sample.font}"/><w:sz w:val="${sample.size * 2}"/>`;
  const run = (value: string) => `<w:r><w:rPr>${font}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const content = `<w:p><w:pPr>${paragraph}</w:pPr>${(split ? [...text] : [text]).map(run).join("")}</w:p>`;
  const kind = sample.story;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body>${kind === "body" ? content : `<w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>`,
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
      [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1">${content}</w:${kind}></w:${kind}s>`
    })
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        stdin: toByteSource(""), signal: new AbortController().signal, ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    const pdf = PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, plain untracked text.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 creates a separate
// SwBlankPortion in itrform2.cxx and formats/paints it through porexp.cxx.
for (const sample of samples) for (const route of ["sync", "command"] as const)
it(`completes ${sample.story} ${sample.font} ${sample.size} ${sample.mode} portions (${route})`, async () => {
  const glyphs = (await convert(fixture(sample), route)).filter(g => g.unicode !== " ");
  const expected = sample.glyphs.filter(g => g[0] !== " ");
  assert.equal(glyphs.length, expected.length);
  for (const [index, glyph] of glyphs.entries()) {
    const [text, x, y, font, size] = expected[index]!;
    assert.equal(glyph.unicode, text);
    assert.equal(glyph.fontName.split("+").at(-1), font);
    assert.equal(glyph.fontSize, size);
    assert.ok(Math.abs(glyph.matrix[4] - (x as number)) < 0.002, `glyph ${index}: x ${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(glyph.baselineY - (792 - (y as number))) < 0.002, `glyph ${index}: baseline ${glyph.baselineY}, expected ${792 - (y as number)}`);
  }
});

for (const story of ["footnote", "endnote"]) {
  const sample = samples.find(sample => sample.story === story && sample.font === "Arial" && sample.mode === "nbsp")!;
  for (const route of ["sync", "async", "file", "command"] as const)
  it(`retains ${story} NBSP portions across equivalent runs and byte chunks (${route})`, async t => {
    const stream = RetainedOfficeBlocks.prototype.streamBlock;
    t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
      for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
    });
    assert.deepEqual(await convert(fixture(sample, true), route), await convert(fixture(sample), route));
  });

  for (const size of [8, 11, 14.5]) for (const text of ["HH\u00a0\u00a0HH", "\u00a0HH\u00a0HH\u00a0"])
  it(`uses completed body widths for ${story} repeated/edge NBSP at ${size}pt: ${JSON.stringify(text)}`, async () => {
    const reference = (await convert(fixture({...sample, story: "body", size}, false, text), "sync"));
    for (const route of ["sync", "command"] as const) {
      const glyphs = (await convert(fixture({...sample, size}, false, text), route)).slice(-reference.length);
      assert.deepEqual(glyphs.map(g => g.unicode), reference.map(g => g.unicode));
      for (const [index, glyph] of glyphs.entries()) assert.ok(Math.abs(
        glyph.matrix[4] - glyphs[0]!.matrix[4] - (reference[index]!.matrix[4] - reference[0]!.matrix[4])) < 0.002,
      `glyph ${index}: relative x ${glyph.matrix[4] - glyphs[0]!.matrix[4]}, expected ${reference[index]!.matrix[4] - reference[0]!.matrix[4]}`);
      assert.deepEqual(await convert(fixture({...sample, size}, true, text), route), await convert(fixture({...sample, size}, false, text), route));
    }
  });

  for (const mode of ["space", "nbsp"]) for (const route of ["sync", "command"] as const)
  it(`keeps ${story} narrow ${mode} line breaks (${route})`, async () => {
    const glyphs = (await convert(fixture({...sample, mode}, false, `HH HH${mode === "nbsp" ? "\u00a0" : " "}HH`, '<w:ind w:right="8200"/>'), route)).filter(g => g.unicode === "H");
    assert.equal(glyphs.length, 6);
    assert.equal(glyphs[2]!.baselineY === glyphs[4]!.baselineY, mode === "nbsp");
    assert.equal(glyphs[0]!.baselineY === glyphs[2]!.baselineY, mode === "space");
  });
}
for (const failure of ["none", "input limit", "limit", "cancel", "storage"] as const)
it(`preserves note nonbreaking space source and output on ${failure}`, async t => {
  const sample = samples.find(sample => sample.story === "footnote" && sample.font === "Arial" && sample.mode === "nbsp")!;
  const input = fixture(sample), backing = createMemoryFuseFileSystem();
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}},
      signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1000} : failure === "input limit" ? {maxInputBytes: 1} : {}
    });
    if (failure === "storage" || failure === "none") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    assert.equal(injected, failure !== "input limit");
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384);
    assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
