import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573, MPL-2.0:
// chart2/qa/extras/data/xlsx/column-style.xlsx, SHA256
// af1018c6fbcefc8e261d2a8451dbbfbacf83125aab9755219f411ab08649bbba.
const original = readFileSync(new URL("./fixtures/column-style.xlsx", import.meta.url));
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const chart = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const colors = { title: "FF0000", catAx: "00AA00", valAx: "0000FF" };

function workbook(mode: "white" | "black" | "rgb" | "theme") {
  if (mode === "white") return original;
  const entries = readZipArchiveEntries(original);
  for (const path of ["xl/charts/chart1.xml", "xl/theme/theme1.xml"]) {
    function write(node: XmlElement, owner = "", text = false): string {
      if (node.namespace === chart && Object.hasOwn(colors, node.localName)) owner = node.localName;
      text ||= node.namespace === chart && node.localName === "txPr";
      if (node.namespace === drawing && node.localName === "schemeClr" && text && owner) {
        const value = mode === "black" ? "dk1" : mode === "theme" ? { title: "lt1", catAx: "dk1", valAx: "accent1" }[owner]! : colors[owner as keyof typeof colors];
        return `<a:${mode === "rgb" ? "srgbClr" : "schemeClr"} val="${value}"/>`;
      }
      if (path.endsWith("theme1.xml") && mode === "theme" && node.namespace === drawing && ["lt1", "dk1", "accent1"].includes(node.localName)) {
        const color = { lt1: colors.title, dk1: colors.catAx, accent1: colors.valAx }[node.localName];
        return `<${node.name}><a:srgbClr val="${color}"/></${node.name}>`;
      }
      const attrs = node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("");
      return `<${node.name}${attrs}>${escapeXlsx(node.text)}${node.children.map(n => write(n, owner, text)).join("")}</${node.name}>`;
    }
    entries.set(path, new TextEncoder().encode(write(parseXml(new TextDecoder().decode(entries.get(path)!)))));
  }
  return createStoredZipArchive(Object.fromEntries(entries));
}

it("uses independent title and tick text colors from DrawingML with async API parity", async t => {
  const drawText = t.mock.method(Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>, "drawText");
  const page = Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>;
  const rectangles = t.mock.method(page, "drawRect"), lines = t.mock.method(page, "drawLine");
  const outputs = new Map<string, Uint8Array>();
  let shapes: unknown;
  let labels: string[] | undefined;
  for (const mode of ["white", "black", "rgb", "theme"] as const) {
    const expected = (owner: keyof typeof colors) => {
      const hex = mode === "white" ? "FFFFFF" : mode === "black" ? "000000" : colors[owner];
      return { r: parseInt(hex.slice(0, 2), 16) / 255, g: parseInt(hex.slice(2, 4), 16) / 255, b: parseInt(hex.slice(4, 6), 16) / 255 };
    };
    let reference: Uint8Array | undefined;
    // Exercise all routes with distinct title/category/value colors; other paints run once.
    for (const route of mode === "rgb" ? ["bytes", "file", "command"] : ["bytes"]) {
      drawText.mock.resetCalls(); rectangles.mock.resetCalls(); lines.mock.resetCalls();
      const input = workbook(mode), files = new Map([["/input.xlsx", input]]), filesystem = createMemoryFuseFileSystem();
      await writeFuseFile(filesystem, "/input.xlsx", input);
      const args = ["--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
      const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, { filesystem:filesystem, ...io })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs:filesystem,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      if (mode !== "theme") {
        const drawing = { rectangles: rectangles.mock.calls.map(call => call.arguments), lines: lines.mock.calls.map(call => call.arguments) };
        if (shapes) assert.deepEqual(drawing, shapes, "text paint does not change series, background or grid paints");
        shapes = drawing;
      }
      const calls = drawText.mock.calls;
      const title = calls.find(call => call.arguments[0] === "Chart Title")!;
      assert.ok(title, "chart title content is preserved");
      assert.deepEqual(title.arguments[1]!.color, expected("title"), `${mode}/${route}: title color`);
      const ticks = calls.filter(call => call.arguments[1]!.size === 8);
      const categoryY = Math.min(...ticks.map(call => call.arguments[1]!.y));
      const categories = ticks.filter(call => call.arguments[1]!.y === categoryY);
      const values = ticks.filter(call => call.arguments[1]!.y !== categoryY);
      assert.deepEqual(categories.map(call => call.arguments[0]), ["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
      assert.ok(values.length >= 4);
      for (const call of categories) assert.deepEqual(call.arguments[1]!.color, expected("catAx"), `${mode}/${route}: category color`);
      for (const call of values) assert.deepEqual(call.arguments[1]!.color, expected("valAx"), `${mode}/${route}: value color`);
      const text = calls.map(call => call.arguments[0]);
      if (labels) assert.deepEqual(text, labels, "paint changes preserve text content");
      labels = text;
      const output = route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(filesystem, "/input.pdf");
      if (reference) assert.deepEqual(output, reference, `${mode}: all async APIs agree`);
      reference = output;
      if (mode === "rgb") {
        const images = PdfDocument.load(output).getPage(0).evaluateDisplayList().images;
        assert.ok(images.length);
        const pixels = images[0]!.decodedRgba!;
        for (const color of Object.values(colors)) {
          const channels = [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16));
          let count = 0;
          for (let i = 0; i < pixels.length; i += 4) if (channels.every((c, channel) => pixels[i + channel] === c)) count++;
          assert.ok(count > 10, `${color}: explicit text color is visible in the chart image`);
        }
      }
    }
    outputs.set(mode, reference!);
  }
  assert.notDeepEqual(outputs.get("white"), outputs.get("black"), "white and black text produce different PDFs");
});

for (const type of ["line", "scatter", "bar"] as const) it(`keeps ${type} axis titles and tick paints separate`, async t => {
  const fill = (hex: string) => `<c:txPr><a:p><a:pPr><a:defRPr><a:solidFill><a:srgbClr val="${hex}"/></a:solidFill></a:defRPr></a:pPr></a:p></c:txPr>`;
  const title = (label: string, color: string) => `<c:title><c:tx><c:rich><a:p><a:r><a:t>${label}</a:t></a:r></a:p></c:rich></c:tx>${fill(color)}</c:title>`;
  const range = "<c:numRef><c:f>Sheet1!$B$3:$B$11</c:f></c:numRef>";
  const entries = readZipArchiveEntries(original);
  entries.set("xl/charts/chart1.xml", new TextEncoder().encode(`<c:chartSpace xmlns:c="${chart}" xmlns:a="${drawing}"><c:chart>
    ${title("Painted title", "FF0000")}<c:plotArea><c:${type}Chart>
    ${type === "scatter" ? '<c:scatterStyle val="lineMarker"/>' : type === "bar" ? '<c:barDir val="bar"/><c:grouping val="clustered"/>' : ""}
    <c:ser>${type === "scatter" ? `<c:xVal>${range}</c:xVal><c:yVal>${range}</c:yVal>` : `<c:val>${range}</c:val>`}</c:ser></c:${type}Chart>
    <c:${type === "scatter" ? "valAx" : "catAx"}><c:axPos val="b"/>${fill("00AA00")}${type === "scatter" ? "" : title("Category title", "AA00AA")}</c:${type === "scatter" ? "valAx" : "catAx"}>
    <c:valAx><c:axPos val="l"/>${fill("0000FF")}${type === "scatter" ? "" : title("Value title", "AA00AA")}</c:valAx>
    </c:plotArea></c:chart></c:chartSpace>`));
  const drawText = t.mock.method(Object.getPrototypeOf(PdfDocument.create().addPage()) as ReturnType<PdfDocument["addPage"]>, "drawText");
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const calls = drawText.mock.calls;
  assert.deepEqual(calls.find(call => call.arguments[0] === "Painted title")!.arguments[1]!.color, { r: 1, g: 0, b: 0 });
  const ticks = calls.filter(call => call.arguments[1]!.size === 8);
  const minimumY = Math.min(...ticks.map(call => call.arguments[1]!.y));
  for (const call of ticks) {
    const category = (call.arguments[1]!.y === minimumY) !== (type === "bar");
    assert.deepEqual(call.arguments[1]!.color, category ? { r: 0, g: 170 / 255, b: 0 } : { r: 0, g: 0, b: 1 });
  }
  if (type !== "scatter") for (const label of ["Category title", "Value title"]) {
    const call = calls.find(call => call.arguments[0] === label);
    assert.ok(call, label);
    assert.deepEqual(call.arguments[1]!.color, { r: 170 / 255, g: 0, b: 170 / 255 });
  }
});
