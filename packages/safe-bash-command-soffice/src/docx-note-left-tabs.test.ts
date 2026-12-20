import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Mode = "command" | "file" | "sync";
async function convert(input: Uint8Array, mode: Mode, failure?: "output" | "input" | "cancel") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"], controller = new AbortController();
    let stderr = "";
    if (failure === "cancel") controller.abort();
    const options = {
      signal: controller.signal,
      limits: failure === "output" ? {maxOutputBytes: 1} : failure === "input" ? {maxInputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}
    };
    const execute = () => mode === "sync" ? runSofficeCliSync(args, files) : mode === "file"
      ? runSofficeFileCli(args, {filesystem: fs, ...options})
      : createSofficeCommand({limits: options.limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), stdin: toByteSource(""), ...options});
    if (failure) {
      await assert.rejects(async () => execute(), failure === "cancel" ? {name: "AbortError"} : {message: failure === "output" ? "Output byte limit exceeded" : "Input byte limit exceeded"});
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } else {
      const result = await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    }
    assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (!failure) return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.16, `${actual} vs ${expected}`);
for (const kind of ["footnote", "endnote"] as const) {
  for (const mode of ["command", "file", "sync"] as const) {
    for (const [variant, afterX] of [["default", 162.1], ["direct72", 162.1], ["direct144", 234.1], ["inherited144", 234.1], ["override216", 306.1], ["clear144", kind === "footnote" ? 162.1 : 126.1]] as const) {
      it(`retains recorded WASM ${kind} left stops: ${variant} (${mode})`, async () => {
        const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-left-tabs/note-left-tabs-${kind}-${variant}.docx`, import.meta.url)));
        const pdf = (await convert(input, mode))!;
        assert.equal(pdf.pageCount, 1);
        const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(g => g.unicode).join("");
        const marker = kind === "footnote" ? "1" : "i";
        assert.equal(text, `Before ${marker}after.Second body paragraph.${marker}BeforeAfterSecond paragraph`);
        const note = text.lastIndexOf(`${marker}Before`), after = text.lastIndexOf("After"), second = text.lastIndexOf("Second paragraph");
        // @matbee/libreoffice-converter 2.7.2 WASM, LibreOfficeDev 24.8.8.0.0.
        // Named note styles use a different font/line box; retain their baselines too.
        const inherited = ["inherited144", "override216", "clear144"].includes(variant);
        const baseline = kind === "footnote" ? inherited ? 692 : 691.6 : inherited ? 135.75 : 136.7;
        close(glyphs[note]!.matrix[4], 90.1);
        close(glyphs[after]!.matrix[4], afterX);
        for (const glyph of glyphs.slice(note, second)) close(792 - glyph.baselineY, baseline);
        close(glyphs[second]!.matrix[4], 90.1);
        close(792 - glyphs[second]!.baselineY, kind === "footnote" ? 717.45 : inherited ? 161.2 : 162.55);
        close(glyphs[0]!.matrix[4], 90.1);
        close(792 - glyphs[0]!.baselineY, 83.25);
      });
    }
    for (const alignment of ["left", "center", "right"])
    it(`resets ${kind} authored stops after an underlined ${alignment} paragraph (${mode})`, async () => {
      const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
      const input = createStoredZipArchive(Object.fromEntries(Object.entries({
        "word/settings.xml": `<w:settings ${ns}><w:defaultTabStop w:val="720"/></w:settings>`,
        "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
        "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
        [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:pPr><w:pStyle w:val="Child"/><w:jc w:val="${alignment}"/><w:tabs><w:tab w:val="clear" w:pos="2880"/><w:tab w:val="left" w:pos="4320"/></w:tabs></w:pPr><w:r><w:${kind}Ref/><w:t>A</w:t></w:r><w:r><w:rPr><w:u w:val="single"/><w:color w:val="0000FF"/></w:rPr><w:tab/></w:r><w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t><w:tab/><w:t>D</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
        "word/styles.xml": `<w:styles ${ns}><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:tabs><w:tab w:val="left" w:pos="2880"/></w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
      }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
      const {glyphs, paths} = (await convert(input, mode))!.getPage(0).evaluateDisplayList();
      const text = glyphs.map(g => g.unicode).join("");
      const a = glyphs[text.lastIndexOf("A")]!, b = glyphs[text.lastIndexOf("B")]!, label = glyphs[text.lastIndexOf("A") - 1]!;
      close(b.matrix[4] - label.matrix[4], 216);
      if (alignment === "left") close(label.matrix[4], 90);
      if (alignment === "center") close((label.matrix[4] + b.matrix[4] + b.advanceWidth) / 2, 306);
      if (alignment === "right") close(b.matrix[4] + b.advanceWidth, 522);
      const underline = paths.filter(path => path.strokeColor?.b === 1);
      assert.equal(underline.length, 1);
      const [start, end] = underline[0]!.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      close(start.x, a.matrix[4] + a.advanceWidth);
      close(end.x, b.matrix[4]);
      close(glyphs[text.lastIndexOf("D")]!.matrix[4], 126);
    });
  }
  for (const mode of ["command", "file"] as const) for (const failure of ["output", "input", "cancel"] as const)
    it(`keeps authored ${kind} source/output atomic on ${failure} (${mode})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-left-tabs/note-left-tabs-${kind}-direct144.docx`, import.meta.url)));
      await convert(input, mode, failure);
    });
}
