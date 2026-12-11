import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const lines = (group: number, count = 6) => Array.from({length: count}, (_, index) => `Group${group}Line${index + 1}`);
const paragraph = (text: string[], keep = "<w:keepLines/>") => `<w:p><w:pPr>${keep}<w:widowControl w:val="false"/><w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/></w:rPr>${text.map(value => `<w:t>${value}</w:t>`).join("<w:br/>")}</w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${body}<w:sectPr><w:pgSz w:w="8640" w:h="5760"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)});
async function convert(input: Uint8Array, route: "sync" | "async" | "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(Buffer.compare(route === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, input), 0);
    const pdf = PdfDocument.load(route === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    return Array.from({length: pdf.pageCount}, (_, index) => {
      const page = pdf.getPage(index);
      assert.equal(page.width, 432); assert.equal(page.height, 288);
      const glyphs = page.evaluateDisplayList().glyphs;
      const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
      return baselines.map(y => glyphs.filter(glyph => glyph.baselineY === y).map(glyph => glyph.unicode).join(""));
    });
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "async", "command"] as const) {
  for (const keep of ["<w:keepLines/>", ...["1", "true", "on", "0", "false", "off"].map(value => `<w:keepLines w:val="${value}"/>`), ""])
  it(`keeps fitting paragraphs only when enabled (${route}, ${keep || "absent"})`, async () => {
    const enabled = ["<w:keepLines/>", '<w:keepLines w:val="1"/>', '<w:keepLines w:val="true"/>', '<w:keepLines w:val="on"/>'].includes(keep);
    const groups = Array.from({length: 5}, (_, group) => lines(group + 1));
    const pages = await convert(document(groups.map(group => paragraph(group, keep)).join("")), route);
    assert.deepEqual(pages, enabled ? groups : [groups.flat().slice(0, 10), groups.flat().slice(10, 20), groups.flat().slice(20)]);
  });
  it(`splits an oversized kept paragraph without blank pages or lost lines (${route})`, async () => {
    const content = lines(1, 23);
    assert.deepEqual(await convert(document(paragraph(content) + paragraph(lines(2, 2))), route), [content.slice(0, 10), content.slice(10, 20), [...content.slice(20), ...lines(2, 2)]]);
  });
  it(`keeps wrapped lines together without keeping unmarked neighbors (${route})`, async () => {
    const target = paragraph(["wrapped ".repeat(30).trim()]);
    const targetPages = await convert(document(target), route);
    assert.equal(targetPages.length, 1);
    assert.ok(targetPages[0]!.length > 2);
    const filler = lines(1, 8), following = lines(2, 8);
    const pages = await convert(document(paragraph(filler, "") + target + paragraph(following, "")), route);
    assert.deepEqual(pages[0], filler);
    assert.deepEqual(pages[1]!.slice(0, targetPages[0]!.length), targetPages[0]);
    assert.ok(pages[1]!.includes("Group2Line1"));
    assert.equal(pages.length, 3);
    assert.deepEqual(pages.flat(), [...filler, ...targetPages[0]!, ...following]);
  });
  it(`keeps a paragraph that fills the page without adding a blank page (${route})`, async () => {
    assert.deepEqual(await convert(document(paragraph(lines(1, 10)) + paragraph(lines(2, 10))), route), [lines(1, 10), lines(2, 10)]);
  });
  it(`honors explicit page breaks inside kept paragraphs (${route})`, async () => {
    const body = paragraph(["First</w:t><w:br w:type=\"page\"/><w:t>Second", "Third"]);
    assert.deepEqual(await convert(document(body), route), [["First"], ["Second", "Third"]]);
  });
  for (const name of ["input", "control"])
  it(`matches native page membership for the supplied ${name} (${route})`, async () => {
    const pages = await convert(readFileSync(new URL(`./fixtures/keep-lines/${name}.docx`, import.meta.url)), route);
    const groups = Array.from({length: 5}, (_, group) => lines(group + 1));
    assert.deepEqual(pages, name === "input" ? groups : [groups.flat().slice(0, 10), groups.flat().slice(10, 20), groups.flat().slice(20)]);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves kept source and existing output on ${failure}`, async () => {
  const input = document(paragraph(lines(1)) + paragraph(lines(2))), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
