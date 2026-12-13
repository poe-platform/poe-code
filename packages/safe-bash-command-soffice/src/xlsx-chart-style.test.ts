import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/data/xlsx/tdf119138-missing-autotitledeleted.xlsx.
// Original SHA256: 5f933913bb9a6c5c9404b778dc0d8e2f78c3eeb07cfb20087b19ddd47908cca1.
// Only drawing1.xml changed: keep the first anchor (already at A10) to avoid overlap.
const original = readFileSync(new URL("./fixtures/chart-built-in-style.xlsx", import.meta.url));

for (const style of [10, 11]) it(`uses built-in chart style ${style} through both APIs and keeps live data`, async t => {
  let originalPicture: Uint8Array | undefined;
  let originalBarHeight = 0;
  for (const value of [10, 80]) {
    const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
    const chart = "xl/charts/chart1.xml", sheet = "xl/worksheets/sheet1.xml";
    entries.set(chart, encode.encode(decode.decode(entries.get(chart)).replace('<style val="10"/>', `<style val="${style}"/>`)));
    entries.set(sheet, encode.encode(decode.decode(entries.get(sheet)).replace('<c r="B2" t="n"><v>10</v>', `<c r="B2" t="n"><v>${value}</v>`)));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    // Keep API parity for each palette; the edited value still checks live bar geometry.
    for (const route of value === 10 ? ["buffered", "command"] : ["buffered"]) {
      const labels: string[] = [];
      const drawText = PdfPage.prototype.drawText;
      const drawTextMock = t.mock.method(PdfPage.prototype, "drawText", function (this: PdfPage, ...args: Parameters<typeof drawText>) {
        labels.push(args[0]);
        return drawText.apply(this, args);
      });
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      drawTextMock.mock.restore();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      for (const label of ["Bar Chart", "Test number", "Sample length (mm)", "Batch 1", "Batch 2", "2", "7"])
        assert.ok(labels.includes(label), `style ${style}: retains chart label ${label}`);
      const output = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) assert.deepEqual(output, reference, "both APIs produce the same PDF");
      reference = output;
      const pdf = PdfDocument.load(output);
      const images = pdf.getPage(0).evaluateDisplayList().images;
      assert.equal(images.length, 1);
      const image = images[0]!, pixels = image.decodedRgba!;
      // Native chart style 10 uses accent1/accent2; 11 fades accent1 per series.
      const colors = style === 10 ? [[79, 129, 189], [192, 80, 77]] : [[70, 114, 168], [147, 169, 206]];
      for (const [series, color] of colors.entries()) {
        const columnCounts = new Map<number, number>();
        let bars = 0, legend = 0;
        for (let i = 0; i < pixels.length; i += 4) if (color.every((c, offset) => Math.abs(pixels[i + offset]! - c) <= 1)) {
          if ((i / 4) % image.width > image.width * 0.88) legend++;
          else {
            bars++;
            const column = (i / 4) % image.width;
            columnCounts.set(column, (columnCounts.get(column) ?? 0) + 1);
          }
        }
        assert.ok(bars > 100, `style ${style}: bars use ${color}`);
        assert.ok(legend > 20, `style ${style}: legend uses ${color}`);
        if (series === 0 && route === "buffered") {
          const firstBarHeight = columnCounts.get(Math.min(...columnCounts.keys()))!;
          if (value === 10) originalBarHeight = firstBarHeight;
          else assert.ok(firstBarHeight > originalBarHeight * 3, "B2 increases the first bar's height");
        }
      }
      if (route === "buffered") {
        if (value === 10) originalPicture = pixels;
        else assert.notDeepEqual(pixels, originalPicture, "changing B2 changes the chart without changing its palette");
      }
      assert.ok(pdf.extractText().includes("Batch 1"));
      assert.ok(pdf.extractText().includes("Batch 2"));
    }
  }
});

it("keeps explicit series overrides above built-in styles and follows workbook accents", async () => {
  for (const style of [10, 11]) {
    let reference: Uint8Array | undefined;
    for (const explicit of [false, true]) {
      const entries = readZipArchiveEntries(original), encode = new TextEncoder(), decode = new TextDecoder();
      const chart = "xl/charts/chart1.xml", theme = "xl/theme/theme1.xml";
      let xml = decode.decode(entries.get(chart)).replace('<style val="10"/>', `<style val="${style}"/>`);
      // The second series sorts first: palette position follows c:order, not XML order.
      xml = xml.replace('<order val="0"/>', '<order val="2"/>');
      const expected = style === 10 ? ["00AA00", "FF0000"] : ["FF8787", "E30000"];
      let index = 0;
      xml = xml.replaceAll("<spPr>", () => {
        const color = expected[index++];
        return explicit ? `<spPr><a:solidFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:srgbClr val="${color}"/></a:solidFill>` : "<spPr>";
      });
      // Explicit controls use a different theme, proving overrides take precedence.
      entries.set(theme, encode.encode(decode.decode(entries.get(theme))
        .replace('val="4F81BD"', `val="${explicit ? "0000FF" : "FF0000"}"`)
        .replace('val="C0504D"', 'val="00AA00"')));
      entries.set(chart, encode.encode(xml));
      const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
      const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = files.get("/input.pdf")!;
      if (reference) assert.deepEqual(output, reference, "custom theme/order palette matches explicit colors despite a different theme");
      reference = output;
    }
  }
});
