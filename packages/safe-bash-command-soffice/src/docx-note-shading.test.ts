import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const shading = '<w:shd w:val="clear" w:fill="FFFF00" w:color="0000FF"/>';
const run = (text: string, properties = "", size = 12) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function fixture(kind: "footnote" | "endnote", properties: string, size = 24) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p>${run("Before ")}<w:r><w:${kind}Reference w:id="1"/></w:r>${run("after.")}</w:p><w:p>${run("Second body paragraph.")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p>${run("Before ")}${run("HH HH", '<w:color w:val="CC0000"/>' + properties, size)}${run(" After")}</w:p><w:p>${run("Second paragraph")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="character" w:styleId="Shading"><w:rPr>${shading}</w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Shading"/></w:style></w:styles>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

for (const route of ["command", "file", "async", "sync"] as const) {
  async function convert(input: Uint8Array) {
    const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const output = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: output})
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
            stdin: toByteSource(""), stdout: {async write() {}}, stderr: output});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const retained = route === "command" || route === "file";
      assert.deepEqual(retained ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), input);
      const document = PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
      assert.equal(document.pageCount, 1);
      return document.getPage(0).evaluateDisplayList();
    } finally { await fs.destroy(); }
  }

  for (const kind of ["footnote", "endnote"] as const) for (const size of [12, 24])
    it(`preserves ${kind} ${size}pt run shading and geometry (${route})`, async () => {
      const plain = await convert(fixture(kind, "", size));
      const coloredPaths = (display: typeof plain) => display.paths.filter(path => path.fillColor && Object.values(path.fillColor).some(value => value !== 0));
      assert.equal(coloredPaths(plain).length, 0);
      const geometry = (display: typeof plain) => display.glyphs.map(g => ({text: g.unicode, matrix: g.matrix.map(value => Math.round(value * 1000) / 1000), size: g.fontSize, font: g.fontName, color: g.color}));
      for (const [variant, properties, color] of [
        ["clear", shading, {r: 1, g: 1, b: 0}],
        ["solid", '<w:shd w:val="solid" w:fill="FFFF00" w:color="0000FF"/>', {r: 0, g: 0, b: 1}],
        ["inherited", '<w:rStyle w:val="Derived"/>', {r: 1, g: 1, b: 0}],
        ["reset", '<w:rStyle w:val="Derived"/><w:shd w:val="nil"/>', undefined],
        ["RGB", '<w:shd w:val="clear" w:fill="123456"/>', {r: 0x12 / 255, g: 0x34 / 255, b: 0x56 / 255}]
      ] as const) {
        const display = await convert(fixture(kind, properties, size));
        assert.deepEqual(geometry(display), geometry(plain), `${variant} preserves glyphs and layout`);
        const paths = coloredPaths(display);
        assert.deepEqual(display.paths.filter(path => !paths.includes(path)), plain.paths, `${variant} preserves note separators`);
        if (!color) { assert.equal(paths.length, 0); continue; }
        assert.ok(paths.length > 0, `${variant} paints a run background`);
        const target = display.glyphs.filter(g => g.color.r === 0.8 && g.color.g === 0 && g.color.b === 0);
        assert.equal(target.map(g => g.unicode).join(""), "HH HH");
        const rectangles = paths.map(path => {
          for (const key of ["r", "g", "b"] as const) assert.ok(Math.abs(path.fillColor![key] - color[key]) < 0.001);
          assert.equal(path.segments.length, 1);
          const rect = path.segments[0]!;
          if (rect.kind !== "rect") throw new Error("expected background rectangle");
          const operation = display.operations!.findIndex(op => op.kind === "path" && op.value === path);
          assert.ok(display.operations!.slice(operation + 1).some(op => op.kind === "glyph" && target.includes(op.value)), "background precedes the red glyphs");
          return rect;
        }).sort((a, b) => a.x - b.x);
        // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2):
        // HH HH backgrounds are 37.95 × 13.75pt at 12pt, 75.95 × 27.55pt at 24pt.
        const left = rectangles[0]!.x, right = rectangles.at(-1)!.x + rectangles.at(-1)!.width;
        assert.ok(Math.abs(right - left - (size === 12 ? 37.95 : 75.95)) <= 0.06);
        for (const [i, rect] of rectangles.entries()) {
          assert.ok(Math.abs(rect.height - (size === 12 ? 13.75 : 27.55)) <= 0.06);
          assert.ok(Math.abs(rect.y - (target[0]!.baselineY - (size === 12 ? 2.55 : 5))) <= 0.06);
          if (i) assert.ok(Math.abs(rect.x - rectangles[i - 1]!.x - rectangles[i - 1]!.width) < 0.06, "background includes the space without gaps");
        }
        const covered = display.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > left && g.matrix[4] + g.advanceWidth / 2 < right && g.baselineY > rectangles[0]!.y && g.baselineY < rectangles[0]!.y + rectangles[0]!.height);
        assert.deepEqual(covered, target, "unshaded neighbors remain outside the background");
        assert.ok(target.every(g => g.fontSize === size));
      }
    });
}

for (const kind of ["footnote", "endnote"] as const) for (const failure of ["output limit", "cancellation"] as const)
  it(`keeps shaded ${kind} source and existing output on ${failure}`, async () => {
    const input = fixture(kind, shading), previous = Uint8Array.of(1, 2, 3);
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    try {
      await writeFuseFile(fs, "/doc.docx", input);
      await writeFuseFile(fs, "/doc.pdf", previous);
      if (failure === "cancellation") controller.abort();
      await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
      }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
      assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    } finally { await fs.destroy(); }
  });
