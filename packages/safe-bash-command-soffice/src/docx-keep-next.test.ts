import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

// Keep the synthetic boundary near 14pt using the 12.65pt font-derived height.
const paragraph = (lines: string[], properties = "") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="266" w:lineRule="auto"/><w:widowControl w:val="0"/>${properties}</w:pPr><w:r><w:t>${lines.join("</w:t><w:br/><w:t>")}</w:t></w:r></w:p>`;
const document = (body: string) => createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="8640" w:h="5760"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`)});
const keep = "<w:keepNext/>";
const filler = paragraph(Array.from({length: 8}, (_, i) => `Filler${i}`));

for (const mode of ["command", "sync", "async"] as const) {
  async function convert(body: string | Uint8Array) {
    const input = typeof body === "string" ? document(body) : body, original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.equal(Buffer.compare(mode === "command" ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
    await fs.destroy();
    return Array.from({length: pdf.pageCount}, (_, i) => {
      const page = pdf.getPage(i);
      assert.equal(page.width, 432); assert.equal(page.height, 288);
      // Inspect rendered glyphs on each page, including their order and bounds.
      const glyphs = page.evaluateDisplayList().glyphs;
      for (const glyph of glyphs) assert.ok(glyph.baselineY >= 72 && glyph.baselineY <= 216);
      return glyphs.map(glyph => glyph.unicode).join("");
    });
  }

  for (const flag of ["", keep, ...["1", "true", "on", "0", "false", "off"].map(value => `<w:keepNext w:val="${value}"/>`)])
  it(`keeps a heading with its following first line (${mode}, ${flag || "absent"})`, async () => {
    const paragraphs = Array.from({length: 5}, (_, i) => paragraph([`Heading${i + 1}`], flag) + paragraph([1, 2, 3].map(line => `Body${i + 1}Line${line}`)));
    const pages = await convert(paragraphs.join(""));
    assert.equal(pages.join(""), Array.from({length: 5}, (_, i) => `Heading${i + 1}` + [1, 2, 3].map(line => `Body${i + 1}Line${line}`).join("")).join(""));
    const active = flag !== "" && !["0", "false", "off"].some(value => flag.includes(`"${value}"`));
    assert.equal(pages.findIndex(page => page.includes("Heading3")), active ? 1 : 0);
    if (active) for (let i = 1; i <= 5; i++) assert.equal(pages.findIndex(page => page.includes(`Heading${i}`)), pages.findIndex(page => page.includes(`Body${i}Line1`)));
  });

  for (const name of ["input", "control"]) it(`paginates the supplied ${name} DOCX (${mode})`, async () => {
    const pages = await convert(readFileSync(new URL(`./fixtures/keep-next/${name}.docx`, import.meta.url)));
    const lines = Array.from({length: 5}, (_, i) => [`Heading${i + 1}`, ...[1, 2, 3].map(line => `Body${i + 1}Line${line}`)]).flat();
    assert.equal(pages.join(""), lines.join(""));
    // These page memberships were checked against the supplied LibreOffice 24.2 PDF.
    assert.deepEqual(pages, [lines.slice(0, 10).join(""), lines.slice(10).join("")]);
    for (let i = 1; i <= 5; i++) {
      const headingPage = pages.findIndex(page => page.includes(`Heading${i}`));
      const bodyPage = pages.findIndex(page => page.includes(`Body${i}Line1`));
      if (name === "input") assert.equal(headingPage, bodyPage);

    }
  });

  it(`moves a chain and keeps only the first line of its final paragraph (${mode})`, async () => {
    const pages = await convert(filler + paragraph(["HeadingA"], keep) + paragraph(["HeadingB"], keep) + paragraph(Array.from({length: 12}, (_, i) => `Body${i};`)));
    assert.equal(pages[0], Array.from({length: 8}, (_, i) => `Filler${i}`).join(""));
    assert.ok(pages[1]!.startsWith("HeadingAHeadingBBody0;"));
    assert.ok(pages[2]!.includes("Body11;"));
    assert.equal(pages.join(""), Array.from({length: 8}, (_, i) => `Filler${i}`).join("") + "HeadingAHeadingB" + Array.from({length: 12}, (_, i) => `Body${i};`).join(""));
  });

  it(`keeps all lines of a linked paragraph (${mode})`, async () => {
    const pages = await convert(paragraph(Array.from({length: 7}, (_, i) => `Filler${i}`)) + paragraph(["HeadingA", "HeadingB"], keep) + paragraph(["Body"]));
    assert.equal(pages[1], "HeadingAHeadingBBody");
  });

  it(`ignores keep-next on a final paragraph (${mode})`, async () => {
    const prefix = paragraph(Array.from({length: 7}, (_, i) => `Filler${i}`));
    assert.deepEqual(await convert(prefix + paragraph(["LastA", "LastB", "LastC"], keep)),
      await convert(prefix + paragraph(["LastA", "LastB", "LastC"])));
  });

  it(`includes paragraph spacing in the required chain height (${mode})`, async () => {
    const prefix = paragraph(Array.from({length: 7}, (_, i) => `Filler${i}`));
    const pages = await convert(prefix + paragraph(["Heading"], keep) + paragraph(["Body"]).replace('w:before="0"', 'w:before="400"'));
    assert.equal(pages[1], "HeadingBody");
  });

  it(`splits an oversized chain without blank pages or lost text (${mode})`, async () => {
    const labels = Array.from({length: 24}, (_, i) => `Heading${i};`);
    const pages = await convert(labels.map(label => paragraph([label], keep)).join("") + paragraph(["End"]));
    assert.equal(pages.join(""), labels.join("") + "End");
    assert.ok(pages.length <= 4);
    assert.ok(pages.every(page => page.length > 0));
  });

  it(`honors an explicit break inside a keep chain (${mode})`, async () => {
    const pages = await convert(paragraph(["Before"], keep) + paragraph(["After"], "<w:pageBreakBefore/>"));
    assert.deepEqual(pages, ["Before", "After"]);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves source and destination on keep-next ${failure}`, async () => {
  const input = document(filler + paragraph(["Heading"], keep) + paragraph(["Body"])), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});
