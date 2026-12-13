import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function numbered(properties: string, inherited = "", override = "", suffix = "space", family = "Arial", size = 18, color = "006699") {
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="H%1."/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:color w:val="${color}"/>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${[1, 2].map(() => `<w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:bdr w:val="none"/></w:rPr><w:t>body word word word word word word word</w:t></w:r><w:r><w:rPr><w:bdr w:val="none"/></w:rPr><w:t>Z</w:t></w:r></w:p>`).join("")}<w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="5600" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, encode(text)])));
}

for (const route of routes)
for (const suffix of ["space", "tab", "nothing"])
for (const style of ["single", "double", "dotted", "dashed", "none"])
it(`retains numbering border ${style}/${suffix} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-border/label-border-next-${style}-${suffix}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  const {glyphs, paths} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(paths.length, style === "none" ? 0 : style === "double" ? 24 : 12);
  for (const path of paths) {
    assert.deepEqual(path.strokeColor, {r: 0.8, g: 0.2, b: 0});
    assert.equal(path.strokeWidth, 1);
    assert.deepEqual(path.dashArray ?? [], style === "dotted" ? [0.5, 1] : style === "dashed" ? [8, 2.5] : []);
    assert.equal(path.dashPhase ?? 0, 0);
  }
  assert.ok(glyphs.length > 20);
  if (suffix === "tab" && style !== "none") {
    const plain = (await convert(new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-border/label-border-next-none-tab.docx", import.meta.url))), route)).getPage(0).evaluateDisplayList().glyphs;
    const body = glyphs.filter(g => g.unicode === "I"), plainBody = plain.filter(g => g.unicode === "I");
    assert.deepEqual(body.map(g => g.matrix[4]), plainBody.map(g => g.matrix[4]), "label clearance finishes before the body tab stop");
  }
});
for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps bordered labels bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-border/label-border-next-single-space.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0, injected = false;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (new TextDecoder().decode(bytes).includes("0.8 0.2 0 RG")) {
          injected = true;
          if (failure === "storage failure") throw stopped;
          controller.abort(stopped);
        }
        return write.call(this, position, bytes);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    if (failure === "storage failure" || failure === "cancel conversion") assert.ok(injected, "fails during border painting");
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

it("keeps numbering border storage reads and writes bounded", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); writes++;
    return write.call(this, position, bytes);
  });
  const pdf = await convert(numbered('<w:bdr w:val="single" w:sz="8" w:space="2" w:color="CC3300"/>'), "command");
  assert.ok(reads > 0 && writes > 0);
  assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 8);
});

// LibreOffice core d1c9e0e4: NumberingManager.cxx retains character borders;
// porfld.cxx -> porexp.cxx paints them. Unlike its clipped label rectangle,
// reserve both sides and the full double frame so authored glyphs stay enclosed.
for (const route of ["sync", "file"] as const)
for (const suffix of ["space", "tab", "nothing"])
it(`resolves label borders and encloses text without styling wrapped body ${suffix} (${route})`, async () => {
  const enabled = '<w:bdr w:val="double" w:sz="12" w:space="3" w:color="339966"/>';
  const disabled = '<w:bdr w:val="none"/>';
  for (const [direct, inherited, override, on] of [
    [enabled, "", "", true], ["", enabled, "", true],
    [disabled, enabled, "", false], ['<w:bdr w:val="nil"/>', enabled, "", false],
    [enabled, "", disabled, false], [disabled, "", enabled, true]
  ] as const) {
    const {glyphs, paths} = (await convert(numbered(direct, inherited, override, suffix), route)).getPage(0).evaluateDisplayList();
    const labels = glyphs.filter(g => g.fontSize === 18 && g.unicode.trim());
    assert.equal(labels.map(g => g.unicode).join(""), "H9.H10.");
    assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 3, "body wraps");
    assert.equal(paths.length, on ? 16 : 0, "only labels have borders");
    for (const path of paths) {
      assert.equal(path.strokeWidth, 1.5);
      assert.deepEqual(path.strokeColor, {r: 0.2, g: 0.6, b: 0.4});
    }
    if (on) for (let index = 0; index < 2; index++) {
      const points = paths.slice(index * 8, index * 8 + 8).flatMap(p => p.segments.flatMap(s => "x" in s ? [{x: s.x, y: s.y}] : []));
      const left = Math.min(...points.map(p => p.x)), right = Math.max(...points.map(p => p.x));
      const top = Math.max(...points.map(p => p.y)), bottom = Math.min(...points.map(p => p.y));
      const line = labels.filter(g => g.baselineY === labels[index === 0 ? 0 : 3]!.baselineY);
      assert.ok(line[0]!.matrix[4] - left >= 7, `left reserves stroke and padding: ${line[0]!.matrix[4]} - ${left}`);
      const last = line.at(-1)!;
      assert.ok(right - last.matrix[4] - last.advanceWidth >= 6, "right encloses punctuation and double frame");
      assert.ok(top > line[0]!.baselineY && bottom < line[0]!.baselineY);
      const body = glyphs.find(g => g.fontSize === 11 && g.baselineY === line[0]!.baselineY && g.unicode.trim());
      assert.ok(body && body.matrix[4] >= right, "border does not overlap body");
    }
  }
});

for (const route of ["sync", "file"] as const)
it(`uses default border attributes and zero padding (${route})`, async () => {
  for (const attributes of ['', ' w:sz="24" w:space="0" w:color="0000FF"']) {
    const {paths} = (await convert(numbered(`<w:bdr w:val="single"${attributes}/>`), route)).getPage(0).evaluateDisplayList();
    assert.equal(paths.length, 8);
    assert.equal(paths[0]!.strokeWidth, attributes ? 3 : 0.5);
    assert.deepEqual(paths[0]!.strokeColor, {r: 0, g: 0, b: attributes ? 1 : 0});
  }
});
