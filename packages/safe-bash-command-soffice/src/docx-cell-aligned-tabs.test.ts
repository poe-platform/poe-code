import {docxCellTabWidths} from "./docx-cell-tab-widths.js";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}

for (const alignment of ["right", "center", "decimal"] as const) {
  // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2).
  const samples: {name: string; glyphs: [string, number, number, number, string][]}[] = JSON.parse(await readFile(new URL(`./fixtures/docx-cell-${alignment}-tabs/expected.json`, import.meta.url), "utf8"));
  for (const route of ["command", "file", "async", "sync"] as const) for (const sample of samples)
  if (route === "command" || route === "sync" || sample === samples[0])
  it(`matches the recorded ${alignment} cell-tab glyphs: ${sample.name} (${alignment}, ${route})`, async () => {
    // The recorded PDF extraction omits ordinary-space glyphs.
    const glyphs = (await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-${alignment}-tabs/${sample.name}.docx`, import.meta.url))), route)).filter(g => g.unicode !== " ");
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g[0]).join(""));
    for (const [index, glyph] of glyphs.entries()) {
      const [, x, y, size, font] = sample.glyphs[index]!;
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.16, `glyph ${index} x: ${glyph.matrix[4]} vs ${x}`);
      assert.ok(Math.abs(792 - glyph.baselineY - y) < 0.16, `glyph ${index} y`);
      assert.equal(glyph.fontSize, size);
      assert.equal(glyph.fontName.replaceAll("-", ""), font.replaceAll("-", ""));
    }
  });

  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const tab = (position: number, value: string = alignment) => `<w:tab w:val="${value}" w:pos="${position}"/>`;
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t>${text.replaceAll("\t", "</w:t><w:tab/><w:t>").replaceAll("\n", "</w:t><w:br/><w:t>")}</w:t></w:r>`;
  function document(paragraphs: string, styles = "", width = 5000) {
    return createStoredZipArchive(Object.fromEntries(Object.entries({
      "word/document.xml": `<w:document ${ns}><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Table"/><w:tblLook w:val="04A0"/><w:tblCellMar><w:left w:w="100"/><w:right w:w="100"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc><w:tc><w:p>${run("Neighbor")}</w:p></w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
      "word/styles.xml": `<w:styles ${ns}>${styles}</w:styles>`
    }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
  }
  for (const route of ["command", "sync"] as const) {
    if (alignment === "decimal") {
      it(`anchors decimal numeric tokens across styled runs and hard breaks (${route})`, async () => {
        const stops = `<w:pPr><w:tabs>${tab(0, "left")}${tab(1440)}${tab(2880)}</w:tabs></w:pPr>`;
        const glyphs = await convert(document(`<w:p>${stops}${run("A\tEUR1")}${run("2", "<w:b/><w:sz w:val=\"32\"/>")}${run(".3\t4.5\nB\t6")}${run("7.8", "<w:i/>")}</w:p>`), route);
        assert.equal(glyphs.map(g => g.unicode).join(""), "AEUR12.34.5B67.8Neighbor");
        const origin = glyphs[0]!.matrix[4], dots = glyphs.filter(g => g.unicode === ".");
        // A completed formatting portion can move the painted anchor by half a twip.
        for (const [index, stop] of [72, 144, 72].entries()) assert.ok(Math.abs(dots[index]!.matrix[4] - origin - stop) <= 0.025 + 1e-6);
        assert.ok(glyphs[5]!.fontName.includes("Bold"));
        assert.equal(glyphs[5]!.fontSize, 16);
        assert.ok(dots[2]!.baselineY < dots[0]!.baselineY);
      });
      it(`uses body decimal numeric-token rules and leaves un-tabbed multi-stop paragraphs left aligned (${route})`, async () => {
        const stops = `${tab(0, "left")}${tab(2880)}`;
        const values = [["12.3", 2], ["1234", 4], ["1,234.5", 5], ["1'234.5", 5], ["EUR12.3", 5], ["12kg", 2], ["12 3.4", 2], [".5", 0], ["plain", 5]] as const;
        const glyphs = await convert(document(values.map(([value]) => `<w:p><w:pPr><w:tabs>${stops}</w:tabs></w:pPr>${run("A\t" + value)}</w:p>`).join("")), route);
        let offset = 0;
        for (const [value, boundary] of values) {
          const origin = glyphs[offset++]!.matrix[4], field = glyphs.slice(offset, offset += value.length);
          assert.equal(field.map(g => g.unicode).join(""), value);
          const anchor = field[boundary]?.matrix[4] ?? field.at(-1)!.matrix[4] + field.at(-1)!.advanceWidth;
          assert.ok(Math.abs(anchor - origin - 144) < 0.02, value);
        }
        const control = await convert(document(`<w:p>${run("12.3")}</w:p>`), route);
        const unTabbed = await convert(document(`<w:p><w:pPr><w:tabs>${tab(0, "left")}${tab(1440)}</w:tabs></w:pPr>${run("12.3")}</w:p>`), route);
        assert.deepEqual(unTabbed.map(g => [g.unicode, g.matrix]), control.map(g => [g.unicode, g.matrix]));
      });
    }
    it(`measures mixed runs through the next tab and resets after hard breaks (${alignment}, ${route})`, async () => {
      const stops = `<w:pPr><w:tabs>${tab(1440)}${tab(2880)}</w:tabs></w:pPr>`;
      const glyphs = await convert(document(`<w:p>${stops}${run("A\tB")}${run("C", "<w:b/>")}${run("\tD\nE\tFG")}</w:p>`), route);
      const control = await convert(document(`<w:p>${run("ABC")}${run("D", "<w:b/>")}${run("EFG")}</w:p>`), route);
      assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGNeighbor");
      const origin = glyphs[0]!.matrix[4];
      const anchor = (first: number, last = first) => {
        const end = glyphs[last]!.matrix[4] + glyphs[last]!.advanceWidth;
        return alignment === "center" ? (glyphs[first]!.matrix[4] + end) / 2 : end;
      };
      assert.ok(Math.abs(anchor(1, 2) - origin - 72) < 0.02);
      assert.ok(Math.abs(anchor(3) - origin - 144) < 0.02, `second tab anchor ${anchor(3) - origin}`);
      // Two painted glyph advances may each lose one 0.012pt PDF text unit.
      assert.ok(Math.abs(anchor(5, 6) - origin - 72) < 0.03);
      assert.equal(glyphs[4]!.matrix[4], origin);
      assert.ok(glyphs[4]!.baselineY < glyphs[0]!.baselineY);
      assert.ok(glyphs[2]!.fontName.includes("Bold"));
      const neighbor = (values: typeof glyphs) => values.slice(7).map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]);
      assert.deepEqual(neighbor(glyphs), neighbor(control));
    });
    it(`merges aligned stops and clears through table and paragraph styles (${alignment}, ${route})`, async () => {
      const styles = `<w:style w:type="table" w:styleId="Base"><w:pPr><w:tabs>${tab(1440)}${tab(2880)}</w:tabs></w:pPr></w:style><w:style w:type="table" w:styleId="Table"><w:basedOn w:val="Base"/><w:tblStylePr w:type="firstCol"><w:pPr><w:tabs>${tab(1440, "clear")}${tab(2160)}</w:tabs></w:pPr></w:tblStylePr></w:style><w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:tabs>${tab(2160, "clear")}${tab(3600)}</w:tabs></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>`;
      const glyphs = await convert(document(`<w:p><w:pPr><w:pStyle w:val="Child"/><w:tabs>${tab(2880, "clear")}${tab(1800)}</w:tabs></w:pPr>${run("A\tB\tC")}</w:p><w:p>${run("D\tE")}</w:p>`, styles), route);
      assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDENeighbor");
      const origin = glyphs[0]!.matrix[4];
      for (const [index, stop] of [[1, 90], [2, 180], [4, 108]])
        assert.ok(Math.abs(glyphs[index!]!.matrix[4] + glyphs[index!]!.advanceWidth / (alignment === "center" ? 2 : 1) - origin - stop!) < 0.02);
    });
    it(`keeps an overlong aligned-tab span at the current position across wraps (${alignment}, ${route})`, async () => {
      const glyphs = await convert(document(`<w:p><w:pPr><w:tabs>${tab(1440)}</w:tabs></w:pPr>${run("A\tBBBB BBBB BBBB BBBB BBBB")}</w:p>`, "", 1300), route);
      assert.equal(glyphs.map(g => g.unicode).join(""), "ABBBBBBBBBBBBBBBBBBBBNeighbor");
      assert.ok(Math.abs(glyphs[1]!.matrix[4] - glyphs[0]!.matrix[4] - glyphs[0]!.advanceWidth) < 0.02);
      assert.ok(glyphs[5]!.baselineY < glyphs[1]!.baselineY);
    });
  }
  for (const route of ["file", "command"] as const)
  for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
  it(`aligned cell tabs preserve bounded storage and atomic output: ${failure} (${alignment}, ${route})`, async () => {
    const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document(`<w:p><w:pPr><w:tabs>${tab(1440)}</w:tabs></w:pPr>${run("A\t12.3")}</w:p>`))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
    const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
      fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
      fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
      fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
      fs.write = async (...args) => {
        if (scratch.has(args[1])) {
          assert.ok(args[3].length <= 16384, "bounded backing writes");
          if (++writes === 8 && failure === "storage limit") throw stopped;
        }
        return write(...args);
      };
      fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {
          largest = Math.max(largest, bytes.length);
          if (failure === "cancel publication") controller.abort(stopped);
          yield bytes;
        }
      })(), options);
      const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
      const io = {stdout: {async write() {}}, stderr: {async write() {}}};
      const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
        : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
      if (failure === "none") {
        assert.equal((await operation()).exitCode, 0);
        assert.ok(largest > 0 && largest <= 16384);
      } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
      fs.read = read;
      assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
      if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
      else {
        const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
        assert.equal(glyphs.map(g => g.unicode).join(""), "A12.3Neighbor");
        assert.ok(Math.abs(glyphs[1]!.matrix[4] - (alignment === "center" ? 155.424 : alignment === "decimal" ? 153.756 : 143.748)) < 0.02);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally { await fs.destroy(); }
  });

}

it("retained tab lookahead preserves split UTF-8 and closes its streams on cancellation", async () => {
  const input = new TextEncoder().encode("é\t1é\t2.\nD\tE"), controller = new AbortController();
  let read = 0, closed = 0;
  const text = (async function* () {
    try { for (const byte of input) { read++; yield Uint8Array.of(byte); } }
    finally { closed++; }
  })();
  const styles = (async function* () {
    try { yield {start: 0, length: input.length, bold: false, italic: false, size: 12, fontFamily: "Courier" as const}; }
    finally { closed++; }
  })();
  const spans = docxCellTabWidths(text, styles, controller.signal);
  assert.deepEqual(await spans.next(), {value: {width: 14.4, decimal: 7.2}, done: false});
  assert.equal(read, 7, "lookahead stops at the next tab");
  assert.deepEqual(await spans.next(), {value: {width: 14.4, decimal: 7.2}, done: false});
  const reason = new Error("cancel tab lookahead");
  controller.abort(reason);
  await assert.rejects(spans.next(), error => error === reason);
  assert.equal(closed, 2);
});
