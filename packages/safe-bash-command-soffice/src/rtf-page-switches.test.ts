import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-page-switches.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(source: string, route: "command" | "file" | "async" | "sync") {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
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
it(`evaluates recorded RTF PAGE switches: ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(text(await convert(sample.rtf, route)), sample.pages);
});

for (const route of ["file", "sync"] as const)
it(`exposes numeric PAGE formatting through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-page-upper-roman")!;
  assert.deepEqual(text(await convert(sample.rtf, route)), sample.pages);
});

const field = (instruction = String.raw`PAGE \\* ROMAN`, cache = "99") => String.raw`{\field{\*\fldinst ${instruction}}{\fldrslt ${cache}}}`;
for (const route of ["command", "async"] as const) {
  it(`retains PAGE format and local styling across adjacent fields and resets (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1 Before ${field(undefined, String.raw`{\b\fs36 9}9`)}${field("PAGE", "")}99\par\plain\pard ${field(String.raw`PAGE \\* alphabetic`)} ${field("NUMPAGES")} ${field("UNKNOWN")} after}`, route);
    assert.deepEqual(text(pdf), ["Before I199a 1 99 after"]);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs[7]!.fontName, "LiberationSerif-Bold");
    assert.equal(glyphs[7]!.fontSize, 18);
    assert.ok(glyphs.slice(8).every(g => g.fontName === "LiberationSerif" && g.fontSize === 12));
  });

  it(`retains numeric PAGE fields through automatic pagination and logical starts (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1\pgnstart5\fs96 ${Array.from({length: 16}, () => String.raw`Page: ${field(String.raw`PAGE \\* Arabic`)}\par `).join("")}}`, route);
    assert.ok(pdf.pageCount > 1);
    for (let page = 0; page < pdf.pageCount; page++)
      assert.ok(pdf.getPage(page).extractText().trim().split("\n").every(line => line === `Page: ${page + 5}`));
  });

  it(`formats numeric PAGE fields in repeating stories (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1\pgnucrm{\header Header ${field(String.raw`PAGE \\* alphabetic`)}\par}{\footer Footer ${field(String.raw`PAGE \\* Arabic`)}\par}Body\page Body}`, route);
    for (const [index, page] of text(pdf).entries()) {
      assert.ok(page.includes(`Header ${index ? "b" : "a"}`), page);
      assert.ok(page.includes(`Footer ${index + 1}`), page);
    }
  });

  it(`keeps totals and hidden fields separate beside live PAGE switches (${route})`, async () => {
    const pdf = await convert(String.raw`{\rtf1{\*\unknown ${field()}}${field()} ${field(String.raw`NUMPAGES \\* ROMAN`)} ${field("PAGE")} 99}`, route);
    assert.deepEqual(text(pdf), ["I I 1 99"]);
  });
}

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves source and previous output on numeric PAGE ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(recorded.cases[0]!.rtf), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel numeric PAGE conversion");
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
  } finally {await fs.destroy();}
});
