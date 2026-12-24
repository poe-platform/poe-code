import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

async function convert(input: Uint8Array, mode: "command" | "sync", failure?: "output limit" | "cancellation") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], controller = new AbortController();
  let stderr = "";
  if (failure === "cancellation") controller.abort();
  const execute = async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (failure) {
    await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } else {
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await execute();
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  }
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (failure) return;
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const lines: {x: number; y: number; text: string}[] = [];
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
    if (!lines.length || Math.abs(lines.at(-1)!.y - glyph.baselineY) > 1) lines.push({x: glyph.matrix[4], y: glyph.baselineY, text: ""});
    lines.at(-1)!.text += glyph.unicode;
  }
  return lines;
}

function document(kind: "footnote" | "endnote", first: string, second: string, defaults = "") {
  const encode = (text: string) => new TextEncoder().encode(text);
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr><w:ind w:left="720"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${first}</w:pPr><w:r><w:${kind}Ref/><w:t>First</w:t></w:r></w:p><w:p><w:pPr>${second}</w:pPr><w:r><w:t>Second</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
  });
}

for (const kind of ["footnote", "endnote"] as const) {
  const marker = kind === "footnote" ? "1" : "i";
  for (const mode of ["command", "sync"] as const) {
    for (const [variant, indented, long] of [["next-plain", false, false], ["next-indent-left", true, true], ["style-plain-long", false, true], ["style-indent-left", true, true]] as const) {
      it(`matches recorded WASM ${kind} left margin and wrapping: ${variant} (${mode})`, async () => {
        const [source, ...suffix] = variant.split("-");
        const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-left-indent/docx-note-paragraph-${source}-${kind}-${suffix.join("-")}.docx`, import.meta.url)));
        const lines = (await convert(input, mode))!.slice(4);
        // @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0.
        // Recorded starts: 126.1pt indented, 90.1pt plain/reset; compare wrap text without trailing spaces.
        const expected = long ? indented ? [
          `${marker}Before ${"note text ".repeat(7)}`.trimEnd(),
          "note text ".repeat(8).trimEnd(), "note text note text note text end."
        ] : [
          `${marker}Before ${"note text ".repeat(7)}note`,
          `text ${"note text ".repeat(8)}`.trimEnd(), "note text note text end."
        ] : [`${marker}Before MARKER after`];
        assert.deepEqual(lines.map(line => line.text.trimEnd()), [...expected, "Second paragraph"]);
        for (const line of lines.slice(0, -1)) assert.ok(Math.abs(line.x - (indented ? 126.1 : 90.1)) <= 0.11, `line start ${line.x}`);
        assert.ok(Math.abs(lines.at(-1)!.x - 90.1) <= 0.11);
      });
    }
    for (const [name, first, second, defaults, x] of [
      ["basedOn inheritance and paragraph reset", '<w:pStyle w:val="Child"/>', "", "", 126.1],
      ["direct zero overrides inherited left margin", '<w:pStyle w:val="Child"/><w:ind w:left="0"/>', "", "", 90.1],
      ["document defaults and explicit reset", "", '<w:ind w:left="0"/>', '<w:ind w:left="720"/>', 126.1],
      ["negative left margin", '<w:ind w:left="-720"/>', "", "", 54.1]
    ] as const) it(`preserves ${kind} ${name} (${mode})`, async () => {
      const lines = (await convert(document(kind, first, second, defaults), mode))!.slice(-2);
      assert.deepEqual(lines.map(({x, text}) => ({x, text})), [{x, text: `${marker}First`}, {x: 90.1, text: "Second"}]);
    });
  }
  for (const failure of ["output limit", "cancellation"] as const) it(`preserves indented ${kind} source and previous output on ${failure}`, async () => {
    await convert(document(kind, '<w:ind w:left="720"/>', ""), "command", failure);
  });
}
