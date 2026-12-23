import assert from "node:assert/strict";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const run = (text: string, style = "") => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Story = "body" | "header" | "footer";
function field(complex: boolean, instruction: string, cache = run("77")) {
  return complex ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>' + instruction.slice(0, 4) + '</w:instrText></w:r><w:r><w:instrText>' + instruction.slice(4) + '</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function source(kind: Story, content: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${kind === "body" ? content : run("Body")}</w:p><w:sectPr>${kind === "body" ? "" : `<w:${kind}Reference w:type="default" r:id="story"/>`}</w:sectPr></w:body></w:document>`),
    ...(kind === "body" ? {} : {
      "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
      "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${content}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
    })
  });
}
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
  const saved = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/input.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 (LibreOfficeDev 24.8.8.0.0):
// SECTION and SECTIONPAGES display cached 77 in body/header/footer with both encodings.
// PAGE displays 1; neither section field is a live counter.
for (const name of ["SECTION", "SECTIONPAGES"]) for (const kind of ["body", "header", "footer"] as const) for (const complex of [false, true])
it(`renders cached ${name} and live pagination in ${kind} (${complex ? "complex" : "simple"})`, async () => {
  const content = run(`Before ${name}: `) + field(complex, ` ${name} `) + run(" After. ") + field(complex, "PAGE", run("99")) + run("/") + field(complex, "NUMPAGES", run("99"));
  const pdf = await convert(source(kind, content), "command");
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(pdf.getPage(0).extractText().trim().split("\n").filter(Boolean).sort(),
    [`Before ${name}: 77 After. 1/1`, ...(kind === "body" ? [] : ["Body"])].sort());
});

for (const name of ["SECTION", "SECTIONPAGES"]) for (const route of ["sync", "async", "file"] as const)
it(`renders cached ${name} through the ${route} SDK route`, async () => {
  const pdf = await convert(source("header", run(`Before ${name}: `) + field(true, name) + run(" After.")), route);
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(pdf.getPage(0).extractText().trim().split("\n").filter(Boolean).sort(), [`Before ${name}: 77 After.`, "Body"]);
});

for (const name of ["SECTION", "SECTIONPAGES"]) for (const complex of [false, true]) it(`preserves split cache styles and empty ${name} boundaries (${complex})`, async () => {
  const content = field(complex, name, "") + run("Before ")
    + field(complex, `${name} \\* MERGEFORMAT`, run("7", "<w:b/>") + run("7", "<w:i/>"))
    + field(complex, name, run("Other")) + run(" After") + field(complex, name, "");
  const pdf = await convert(source("footer", content), "command"), page = pdf.getPage(0);
  assert.deepEqual(page.extractText().trim().split("\n").filter(Boolean).sort(), ["Before 77Other After", "Body"]);
  const glyphs = page.evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.filter(glyph => glyph.unicode === "7").map(glyph => glyph.fontName), ["Carlito-Bold", "Carlito-Italic"]);
  assert.deepEqual(glyphs.filter(glyph => glyph.unicode === "O" || glyph.unicode === "A").map(glyph => glyph.fontName), ["Carlito-Regular", "Carlito-Regular"]);
});

for (const name of ["SECTION", "SECTIONPAGES"]) for (const failure of ["output limit", "cancel publication"] as const)
it(`keeps cached ${name} PDF output atomic on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = source("header", field(true, name)), saved = encode("previous PDF"), scratch = new Set<unknown>();
  let publishing = false;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishing = true; controller.abort(reason); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(failure === "output limit" ? {limits: {maxOutputBytes: 100}} : {}), stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}}),
    error => failure === "output limit" ? error instanceof RangeError : error === reason);
    assert.equal(publishing, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

for (const kind of ["body", "header", "footer"] as const) for (const encoding of ["simple", "complex"])
it(`renders the recorded ${kind} SECTIONPAGES ${encoding} fixture`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-sectionpages/${kind}-sectionpages-${encoding}.docx`, import.meta.url)));
  const pdf = await convert(input, "command");
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual(pdf.getPage(0).extractText().trim().split("\n").filter(Boolean).sort(),
    ["Before SECTIONPAGES: 77 After.", ...(kind === "body" ? [] : ["Body text."])].sort());
});
