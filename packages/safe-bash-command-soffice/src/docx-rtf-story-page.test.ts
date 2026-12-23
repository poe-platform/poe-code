import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import { rtfTextSteps, type RtfTextStep } from "./rtf-text.js";

import { DocxStoryContent, renderDocxStory } from "./docx-stories.js";

const encoder = new TextEncoder(), decoder = new TextDecoder();
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function source(complex: boolean, cached = true, instruction = complex ? "PAGE \\* MERGEFORMAT" : "PAGE") {
  const properties = '<w:rFonts w:ascii="Courier New"/><w:sz w:val="32"/><w:b/><w:i/><w:color w:val="FF0000"/>';
  const result = cached ? run("99", properties) : "";
  // Complex fields bind formatting to the closing run; simple fields use the result run.
  const field = complex ? `<w:r><w:rPr>${cached ? '<w:rFonts w:ascii="Arial"/><w:sz w:val="20"/>' : properties}</w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ${instruction.slice(0, 2)}</w:instrText></w:r><w:r><w:instrText>${instruction.slice(2)}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}<w:r><w:rPr>${properties}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>` : `<w:fldSimple w:instr="${instruction}">${result}</w:fldSimple>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("First page")}</w:p><w:p><w:r><w:br w:type="page"/></w:r>${run("Second page")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encoder.encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    ...Object.fromEntries(["header", "footer"].map(kind => [`word/${kind}.xml`, encoder.encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${run(`${kind.toUpperCase()}: `)}${field}${run(" after")}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)]))
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decoder.decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    return await readFuseFile(fs, "/input.rtf");
  } finally {await fs.destroy();}
}
function inspect(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length, true), groups = new Map<number, number>(), colors = new Map<number, number>();
  const text: (Extract<RtfTextStep, {kind: "text"}> & {story: string})[] = [];
  const margins: Record<string, number> = {};
  let story = "body", pages = 1, step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "page-break") pages++;
    else if (event.kind === "margin") margins[event.side] = event.value;
    else if (event.kind === "text") text.push({...event, story});
    step = parser.next(value);
  }
  return {text, pages, margins};
}

{
  it(`retains a self-closing PAGE field without a cached result (command)`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(source(false, false)));
    for (const kind of ["header", "footer"]) entries[`word/${kind}.xml`] = encoder.encode(decoder.decode(entries[`word/${kind}.xml`]).replace('<w:fldSimple w:instr="PAGE"></w:fldSimple>', '<w:fldSimple w:instr="PAGE"/>'));
    const result = inspect(await convert(createStoredZipArchive(entries), "command"));
    assert.deepEqual(result.text.filter(run => run.pageField).map(run => run.story), ["header", "footer"]);
  });
  for (const kind of ["header", "footer"] as const) it(`retains the reported live ${kind} PAGE field (command)`, async () => {
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: PAGE reopens as
    // 1, 2; appending a page to the exported RTF recalculates a third value, 3.
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-page/docx-rtf-${kind}-property-page.docx`, import.meta.url)));
    const output = await convert(input, "command"), result = inspect(output);
    const fields = result.text.filter(run => run.pageField);
    assert.equal(fields.length, 1);
    assert.equal(fields[0]!.pageField, "PAGE");
    assert.equal(fields[0]!.story, kind);
    assert.equal(result.pages, 2);
    assert.equal(result.margins[kind], 36);
    assert.ok(result.text.filter(run => run.story === kind).map(run => run.value).join("").startsWith(`${kind.toUpperCase()}:1`));
    assert.ok(!decoder.decode(output).includes("99"));
    const rtf = decoder.decode(output), third = rtf.slice(0, rtf.lastIndexOf("}")) + "\\page Third page\\par}";
    assert.equal(inspect(encoder.encode(third)).pages, 3);
    assert.equal(inspect(encoder.encode(third)).text.filter(run => run.pageField === "PAGE").length, 1);
  });
  for (const complex of [false, true]) for (const cached of [false, true]) it(`scopes ${complex ? "complex" : "simple"} PAGE formatting with cached result=${cached} (command)`, async () => {
    const output = await convert(source(complex, cached), "command"), result = inspect(output);
    const fields = result.text.filter(run => run.pageField);
    assert.deepEqual(fields.map(run => [run.story, run.pageField]), [["header", "PAGE"], ["footer", "PAGE"]]);
    for (const field of fields) {
      assert.equal(field.size, cached || complex ? 16 : 11);
      assert.equal(field.bold, cached || complex);
      assert.equal(field.italic, cached || complex);
      assert.equal(field.color, cached || complex ? 0xff0000 : 0);
      if (cached || complex) {
        assert.ok(decoder.decode(output).includes(`{\\f${field.font}\\fnil Courier New;}`));
      }
    }
    for (const kind of ["header", "footer"]) {
      const runs = result.text.filter(run => run.story === kind);
      assert.equal(runs.map(run => run.value).join("").trim(), `${kind.toUpperCase()}: 1 after`);
      assert.ok(runs.filter(run => !run.pageField).every(run => !run.bold && !run.italic && !run.color));
    }
    assert.equal(result.pages, 2);
    assert.ok(!decoder.decode(output).includes("99"));
  });
}

for (const failure of ["output limit", "cancel publication", "unknown format", "unknown trailing switch", "missing switch marker", "extra switch"] as const) it(`keeps source and existing output intact on story PAGE ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = source(true, true, failure === "unknown format" ? "PAGE \\* Roman \\* MERGEFORMAT" : failure === "unknown trailing switch" ? "PAGE \\* ROMAN \\* UNKNOWN" : failure === "missing switch marker" ? "PAGE \\* ROMAN MERGEFORMAT" : failure === "extra switch" ? "PAGE \\* ROMAN \\* MERGEFORMAT \\* UNKNOWN" : "PAGE \\* ROMAN \\* MERGEFORMAT"), previous = encoder.encode("saved");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel publication") controller.abort();
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.rtf", previous);
    const execution = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 200} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel publication") await assert.rejects(async () => execution, {name: "AbortError"});
    else assert.equal((await execution).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});

for (const complex of [false, true]) for (const format of ["ROMAN", "roman"]) for (const suffix of ["", " \\* MERGEFORMAT"]) {
  it(`preserves live ${format} story PAGE instructions${suffix} (complex=${complex}, command)`, async () => {
    const output = await convert(source(complex, true, `PAGE \\* ${format}${suffix}`), "command");
    const rtf = decoder.decode(output);
    assert.equal(rtf.split(`{\\field{\\*\\fldinst PAGE \\\\* ${format}}{\\fldrslt ${format === "ROMAN" ? "I" : "i"}}}`).length - 1, 2, rtf);
    assert.ok(!rtf.includes("99"));
    const result = inspect(output);
    for (const kind of ["header", "footer"]) {
      const runs = result.text.filter(run => run.story === kind);
      assert.equal(runs.map(run => run.value).join("").trim(), `${kind.toUpperCase()}: 1 after`);
      const field = runs.find(run => run.pageField === "PAGE")!;
      assert.equal(field.pageFieldFormat, format === "ROMAN" ? "upperRoman" : "lowerRoman");
      assert.equal(field.size, 16);
      assert.equal(field.bold, true);
      assert.equal(field.italic, true);
      assert.equal(field.color, 0xff0000);
    }
    assert.equal(result.pages, 2);
  });
}

for (const suffix of ["", " \\* MERGEFORMAT"]) for (const [format, expected] of [["ROMAN", ["I", "II", "III"]], ["roman", ["i", "ii", "iii"]]] as const) {
  it(`renders per-field ${format}${suffix} independently of section numbering`, () => {
    const content = new DocxStoryContent(400, 100);
    content.simple(`PAGE \\* ${format}${suffix}`);
    content.endLine();
    assert.deepEqual([1, 2, 3].map(page => renderDocxStory(content.parts, 400, 100, page, 3, "upperLetter")[0]!.runs.map(run => "text" in run ? run.text : "").join("")), expected);
  });
}

for (const kind of ["header", "footer"]) for (const casing of ["upper", "lower"]) {
  it(`matches the recorded WASM live ${casing} Roman ${kind} with MERGEFORMAT`, async () => {
    const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-story-page/${name}.docx`, import.meta.url)));
    const combined = await convert(await fixture(`docx-rtf-roman-adjacent-${kind}-${casing}-merge`), "command");
    const bare = await convert(await fixture(`docx-rtf-${kind}-page-format-${casing}`), "command");
    // The supplied WASM 24.8.8 recordings reopen the bare and combined fields
    // as I/II (or i/ii), and recalculate III (or iii) after adding a page.
    // Identical live RTF retains that already-qualified bare-field behavior.
    assert.deepEqual(combined, bare);
    const rtf = decoder.decode(combined);
    assert.ok(rtf.includes(`PAGE \\\\* ${casing === "upper" ? "ROMAN" : "roman"}`));
    assert.ok(!rtf.includes("99"));
    assert.equal(inspect(combined).pages, 2);
  });
}

for (const complex of [false, true]) for (const format of ["ROMAN", "roman"]) {
  it(`uses section numbering for MERGEFORMAT before ${format} (complex=${complex}, command)`, async () => {
    const output = await convert(source(complex, true, `PAGE \\* MERGEFORMAT \\* ${format}`), "command");
    // Equality also verifies result font, size, emphasis, color and surrounding runs.
    assert.deepEqual(output, await convert(source(complex, true, "PAGE"), "command"));
    const fields = inspect(output).text.filter(run => run.pageField);
    assert.deepEqual(fields.map(run => [run.story, run.pageField, run.value]), [["header", "PAGE", "1"], ["footer", "PAGE", "1"]]);
    assert.ok(!decoder.decode(output).includes("99"));
  });
}

for (const format of ["ROMAN", "roman"]) it(`retains section numbering when MERGEFORMAT precedes ${format}`, () => {
  const content = new DocxStoryContent(400, 100);
  content.simple(`PAGE \\* MERGEFORMAT \\* ${format}`);
  content.endLine();
  for (const [section, expected] of [["decimal", ["1", "2", "3"]], ["upperLetter", ["A", "B", "C"]]] as const) {
    assert.deepEqual([1, 2, 3].map(page => renderDocxStory(content.parts, 400, 100, page, 3, section)[0]!.runs.map(run => "text" in run ? run.text : "").join("")), expected);
  }
});

for (const kind of ["header", "footer"]) it(`recalculates the supplied MERGEFORMAT-first ${kind} after appending a page`, async () => {
  // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: the reversed order
  // renders decimal 1/2, then 3 on an appended page, despite cached 99.
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-page/rtf-roman-merge-adj-${kind}-reversed.docx`, import.meta.url)));
  const output = await convert(input, "command"), rtf = decoder.decode(output);
  const fields = inspect(output).text.filter(run => run.pageField);
  assert.deepEqual(fields.map(run => [run.story, run.pageField, run.value]), [[kind, "PAGE", "1"]]);
  assert.ok(!rtf.includes("99"));
  const fs = createMemoryFuseFileSystem();
  try {
    for (const appended of [false, true]) {
      await writeFuseFile(fs, "/input.rtf", encoder.encode(appended ? rtf.slice(0, rtf.lastIndexOf("}")) + "\\page Third page\\par}" : rtf));
      let diagnostic = "";
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decoder.decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, appended ? 3 : 2);
      for (let page = 0; page < pdf.pageCount; page++) {
        const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs.filter(g => kind === "header" ? g.baselineY > pdf.getPage(page).height - 72 : g.baselineY < 72);
        assert.equal(glyphs.map(g => g.unicode).join(""), `${kind.toUpperCase()}:${page + 1}`);
      }
    }
  } finally {await fs.destroy();}
});

for (const complex of [false, true]) for (const instruction of [
  "PAGE \\* MERGEFORMAT \\* Roman", "PAGE \\* MERGEFORMAT \\* UNKNOWN",
  "PAGE \\* MERGEFORMAT roman", "PAGE \\* MERGEFORMAT \\*",
  "PAGE \\* MERGEFORMAT \\* roman \\* MERGEFORMAT", "NUMPAGES \\* MERGEFORMAT \\* roman",
  "PAGE \\* MERGEFORMAT \\* roman".padEnd(257)
]) it(`rejects malformed MERGEFORMAT-first fields atomically (complex=${complex}, ${instruction.trim()})`, async () => {
  const fs = createMemoryFuseFileSystem(), input = source(complex, true, instruction), previous = encoder.encode("saved");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.rtf", previous);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/input.docx"]), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decoder.decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("field instruction"), diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decoder.decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
