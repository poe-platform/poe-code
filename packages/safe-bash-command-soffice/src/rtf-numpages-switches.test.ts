import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-numpages-switches.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(source: string, route: "command" | "file" | "async" | "sync", format = "pdf") {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "async" || route === "sync") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
const text = (pdf: PdfDocument) => Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join(""));

for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`evaluates recorded RTF NUMPAGES switches: ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(text(await convert(sample.rtf, route)), sample.pages);
});

const field = (instruction = String.raw`NUMPAGES \\* ROMAN`, cache = "99") => String.raw`{\field{\*\fldinst ${instruction}}{\fldrslt ${cache}}}`;
for (const route of ["command", "async"] as const) {
  it(`keeps formatted totals, adjacent fields, caches and literal digits separate (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1 Before ${field(undefined, String.raw`{\b\fs36 9}9`)}${field("NUMPAGES", "")}99\par\plain\pard ${field(String.raw`NUMPAGES \\* alphabetic`)} ${field("PAGE")} ${field("UNKNOWN")} after\page Last}`, route);
    assert.deepEqual(text(pdf), ["Before II299b 1 99 after", "Last"]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.ok(glyphs.slice(7, 9).every(g => g.fontName === "LiberationSerif-Bold" && g.fontSize === 18));
    assert.ok(glyphs.slice(9).every(g => g.fontName === "LiberationSerif" && g.fontSize === 12));
  });

  it(`resolves the final total after automatic pagination and before page selection (${route})`, async () => {
    const source = String.raw`{\rtf1\pgnstart5\margb12000 ${Array.from({length: 16}, () => String.raw`Total: ${field(String.raw`NUMPAGES \\* Arabic`)} literal 99\par `).join("")}}`;
    const pdf = await convert(source, route);
    assert.ok(pdf.pageCount > 1);
    for (let page = 0; page < pdf.pageCount; page++)
      assert.ok(pdf.getPage(page).extractText().trim().split("\n").every(line => line === `Total: ${pdf.pageCount} literal 99`));
    const selected = await convert(source, route, 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"1"}}');
    assert.equal(selected.pageCount, 1);
    assert.deepEqual(text(selected), text(pdf).slice(0, 1));
  });

  it(`keeps NUMPAGES formats local across repeating stories and section defaults (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1\pgnucrm{\header Header ${field(String.raw`NUMPAGES \\* alphabetic`)}\par}{\footer Footer ${field(String.raw`NUMPAGES \\* Arabic`)}\par}${field()} ${field("NUMPAGES")} ${field("PAGE")}\page Body}`, route);
    for (const page of text(pdf)) {
      assert.ok(page.includes("Header b"), page);
      assert.ok(page.includes("Footer 2"), page);
    }
    assert.ok(text(pdf)[0]!.includes("II II I"));
  });

  it(`preserves hidden and unsupported fields beside numeric totals (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1{\*\unknown ${field()}}${field()} ${field(String.raw`NUMPAGES \\* Roman`)} ${field(String.raw`NUMPAGES \\* ROMAN \\* UNKNOWN`)} ${field("PAGE")} 99}`, route);
    assert.deepEqual(text(pdf), ["I 99 99 1 99"]);
  });

  it(`formats final totals in table cells without changing following text (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1\trowd\cellx3000\cellx6000\intbl ${field()} after 99\cell ${field(String.raw`NUMPAGES \\* alphabetic`)}\cell\row\pard\page Last}`, route);
    assert.deepEqual(text(pdf), ["II after 99b", "Last"]);
  });
}

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves source and previous output on numeric NUMPAGES ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(recorded.cases[0]!.rtf), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel numeric NUMPAGES conversion");
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const)
it(`exposes numeric NUMPAGES formatting through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-numpages-upper-roman")!;
  assert.deepEqual(text(await convert(sample.rtf, route)), sample.pages);
});
