import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {OfficeXml} from "./retained-office-xml.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder("utf-8", {ignoreBOM: true}).decode(value);
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(complex: boolean, instruction = "= SUM(ABOVE)", cache = run("77")) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 7))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(7))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
const cell = (content: string, properties = "") => `<w:tc><w:tcPr>${properties}</w:tcPr><w:p>${content}</w:p></w:tc>`;
const row = (...cells: string[]) => `<w:tr>${cells.join("")}</w:tr>`;
const table = (rows: string) => `<w:tbl>${rows}</w:tbl>`;
function document(body: string, tail = "", stories = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${run("Body page two.")}${tail}</w:p>${stories ? '<w:sectPr><w:headerReference w:type="default" r:id="h"/><w:footerReference w:type="default" r:id="f"/></w:sectPr>' : ""}</w:body></w:document>`),
    ...(stories ? {
      "word/_rels/document.xml.rels": encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="h" Type="${r}/header" Target="header.xml"/><Relationship Id="f" Type="${r}/footer" Target="footer.xml"/></Relationships>`),
      "word/header.xml": encode(`<w:hdr xmlns:w="${w}"><w:p>${field(false, "= 2 + 3")}</w:p></w:hdr>`),
      "word/footer.xml": encode(`<w:ftr xmlns:w="${w}">${table(row(cell(run("2"))) + row(cell(field(true))))}</w:ftr>`)
    } : {})});
}
async function convert(input: Uint8Array, sync: boolean) {
  const original = input.slice();
  if (sync) {
    const files = new Map([["/source.docx", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "txt", "--outdir", "/output", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.docx"), original);
    return decode(files.get("/output/source.txt"));
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "txt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    return decode(await readFuseFile(fs, "/output/source.txt"));
  } finally {await fs.destroy();}
}

// Compact recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 WASM.
// Both field encodings produce BOM + 2\n3\nAnswer: 5 End.\nBody page two.\n.
// Literal 77/5 controls retain their digits; standalone arithmetic keeps cache 77.
// Layout-only page boundaries add no TXT paragraph. No live reference runs here.
for (const sync of [false, true]) for (const complex of [false, true])
for (const mode of ["field", "77", "5"])
it(`exports the recorded table total and literal TXT controls (${sync}, ${complex}, ${mode})`, async () => {
  const input = document(table(row(cell(run("2"))) + row(cell(run("3"))) +
    row(cell(run("Answer: ") + (mode === "field" ? field(complex) : run(mode)) + run(" End.")))));
  assert.equal(await convert(input, sync), `\ufeff2\n3\nAnswer: ${mode === "77" ? "77" : "5"} End.\nBody page two.\n`);
});
for (const sync of [false, true]) for (const complex of [false, true])
it(`uses the owning column/table, replaces split caches once and preserves standalone fields (${sync}, ${complex})`, async () => {
  const input = document(table(row(cell(run("100")), cell(run("10"))) + row(cell(run("200")), cell(run("3"))) +
    row(cell(run("Literal 77")), cell(run("Answer: ") + field(complex, "= SUM(ABOVE)", run("7") + run("7")) + run(" End.")))) +
    `<w:p>${run("Between tables")}</w:p>` + table(row(cell(run("2"))) + row(cell(run("3"))) + row(cell(field(complex)))),
    run(" Standalone: ") + field(complex, "= 2 + 3") + run(" / ") + field(complex, "= (2 + 3) * 4") + run(" / ") + field(complex), true);
  assert.equal(await convert(input, sync), `\ufeff100\t10\n200\t3\nLiteral 77\tAnswer: 13 End.\nBetween tables\n2\n3\n5\nBody page two. Standalone: 77 / 77 / 77\n`);
});
for (const sync of [false, true]) it(`sums integer-prefix word labels as zero in command and true-sync TXT (${sync})`, async () => {
  // Same recorded arithmetic as the ODT range matrix; TXT has no live formula.
  for (const value of ["1 Item", "-1 Item", "0 Item", "12 Item", "10"]) {
    const input = document(table(row(cell(run(value.slice(0, 2)) + run(value.slice(2)))) + row(cell(run("2"))) +
      row(cell(run("3"))) + row(cell(run("Answer: ") + field(true) + run(" End.")))));
    assert.equal(await convert(input, sync), `\ufeff${value}\n2\n3\nAnswer: ${value === "10" ? "15" : "5"} End.\nBody page two.\n`);
  }
});
for (const sync of [false, true]) it(`keeps unsupported formula and input spellings opaque (${sync})`, async () => {
  const instructions = ["= SUM(ABOVE)".padEnd(257), "= SUM(ABOVE)+1", "=SUM(LEFT)", "=SUM(A1:A2)", "=2+3"];
  const body = table(row(cell(run("2"))) + row(cell(run("3"))) + row(cell(instructions.map(instruction => field(true, instruction)).join("")))) +
    ["9007199254740992", "1.2.5", "1e309"].map(value => table(row(cell(run(value))) + row(cell(field(false))))).join("");
  assert.equal(await convert(document(body), sync), `\ufeff2\n3\n7777777777\n9007199254740992\n77\n1.2.5\n77\n1e309\n77\nBody page two.\n`);
});
for (const sync of [false, true]) it(`replaces a long split cache once without changing literal text (${sync})`, async () => {
  const input = document(table(row(cell(run("2"))) + row(cell(run("3"))) +
    row(cell(run("Literal 77 🚀 & < > ") + field(true, "= SUM(ABOVE)", run("x".repeat(16383) + "🚀") + run("stale")) + run(" End.")))));
  assert.equal(await convert(input, sync), `\ufeff2\n3\nLiteral 77 🚀 & < > 5 End.\nBody page two.\n`);
});
for (const mode of ["cancel range", "storage failure", "cancel publication", "output limit"] as const)
it(`keeps calculated TXT publication atomic and releases bounded scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(table(row(cell(run("2"))) + row(cell(run("3"))) + row(cell(field(true)))));
  const saved = encode("previous TXT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "5") { reached = true; if (mode === "storage failure") throw failure; }
    return write.call(this, position, bytes);
  });
  const elements = OfficeXml.prototype.elements;
  t.mock.method(OfficeXml.prototype, "elements", async function*(this: OfficeXml, ...args: Parameters<OfficeXml["elements"]>) {
    yield* elements.apply(this, args);
    if (mode === "cancel range" && args[2].includes("gridBefore")) { reached = true; controller.abort(failure); }
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.txt", saved);
    const pending = runSofficeFileCli(["--convert-to", "txt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 10}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.txt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.txt"]);
  } finally {await backing.destroy();}
});

for (const sync of [false, true]) it(`bounds table range work without replacing unqualified caches (${sync})`, async () => {
  for (const [rows, total] of [[1023, "1023"], [1024, "77"]] as const) {
    const input = document(table(row(cell(run("1"))).repeat(rows) + row(cell(field(true)))));
    assert.equal(await convert(input, sync), `\ufeff${"1\n".repeat(rows)}${total}\nBody page two.\n`);
  }
  for (const rows of [
    row(cell(run("2"), '<w:vMerge w:val="restart"/>')) + row(cell(field(false))),
    row(cell(run("9007199254740991"))) + row(cell(run("1"))) + row(cell(field(false))),
    row(cell(run("1".repeat(257)))) + row(cell(field(false))),
    row(cell(run("2")), cell(run("3"))) + row(cell(field(false))),
    row(...Array.from({length: 64}, () => cell(run("1")))) + row(...Array.from({length: 64}, () => cell(field(false))))
  ]) {
    const output = await convert(document(table(rows)), sync);
    assert.ok(output.endsWith(`77\nBody page two.\n`));
  }
});
