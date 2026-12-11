import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { escapeXlsx } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

// Attached deck was rendered independently by LibreOffice WASM 2.7.2:
// category A is 10/15 + 5/15; B is 20/35 + 15/35, on a 0..100% axis.
const original = new Uint8Array(readFileSync(new URL("./fixtures/chart-percent-columns.pptx", import.meta.url)));
const encoder = new TextEncoder(), decoder = new TextDecoder();
function deck(grouping: string, values?: number[][], horizontal = false) {
  const entries = readZipArchiveEntries(original), path = "ppt/charts/chart1.xml";
  let series = -1;
  function write(node: XmlElement): string {
    if (node.localName === "ser") series++;
    if (node.localName === "grouping") return `<c:grouping val="${grouping}"/>`;
    if (node.localName === "barDir" && horizontal) return '<c:barDir val="bar"/>';
    if (node.localName === "numCache" && values) return `<c:numCache>${values[series]!.map((value, id) => `<c:pt idx="${id}"><c:v>${value}</c:v></c:pt>`).join("")}</c:numCache>`;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escapeXlsx(a.value)}"`).join("")}>${escapeXlsx(node.text)}${node.children.map(write).join("")}</${node.name}>`;
  }
  entries.set(path, encoder.encode(write(parseXml(decoder.decode(entries.get(path))))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const horizontal of [false, true]) for (const grouping of ["percentStacked", "stacked", "clustered"]) {
  for (const values of [undefined, [[0, 20], [0, 15]], [[0, 0], [0, 0]], [[1e308, 20], [1e308, 15]]]) {
    if (values?.[0]?.[0] === 1e308 && grouping !== "percentStacked") continue;
    it(`renders ${grouping} ${horizontal ? "bars" : "columns"} with ${values ? values[0]![0] : "reference"} values`, async () => {
      const input = !horizontal && grouping === "percentStacked" && !values ? original : deck(grouping, values, horizontal);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/deck.pptx", input);
      let stderr = "";
      try {
        const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/deck.pptx"], {
          filesystem: fs, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decoder.decode(bytes); } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/deck.pdf"));
        const paths = pdf.getPage(0).evaluateDisplayList().paths;
        const colored = paths.filter(path => path.fillColor && Math.abs(path.fillColor.b - path.fillColor.r) > 0.1);
        assert.ok(colored[0]!.fillColor!.b > colored[0]!.fillColor!.r, "first series stays blue");
        assert.ok(colored[3]!.fillColor!.r > colored[3]!.fillColor!.b, "second series stays orange");
        const bars = paths.filter(path => path.fillColor && Math.abs(path.fillColor.b - path.fillColor.r) > 0.1)
          .map(path => { const rect = path.segments.find(segment => segment.kind === "rect"); assert.ok(rect); return rect; });
        assert.equal(bars.length, 6, "four data segments and two legend swatches");
        const [a, b, , c, d] = bars;
        const length = (rect: NonNullable<typeof a>) => horizontal ? rect.width : rect.height;
        const position = (rect: NonNullable<typeof a>) => horizontal ? rect.x : rect.y;
        const category = (rect: NonNullable<typeof a>) => horizontal ? rect.y : rect.x;
        for (const rect of bars) assert.ok([rect.x, rect.y, rect.width, rect.height].every(Number.isFinite));
        if (grouping === "clustered") {
          assert.notEqual(category(a!), category(c!));
          assert.equal(position(a!), position(c!));
        } else {
          assert.equal(category(a!), category(c!));
          assert.ok(Math.abs(position(a!) + length(a!) - position(c!)) < 0.001);
          assert.ok(Math.abs(position(b!) + length(b!) - position(d!)) < 0.001);
        }
        const totalA = length(a!) + length(c!), totalB = length(b!) + length(d!);
        if (values?.[0]?.[0] === 0) assert.equal(totalA, 0);
        else {
          assert.ok(Math.abs(length(a!) / totalA - (values ? 0.5 : 2 / 3)) < 0.00001);
          assert.ok(Math.abs(totalA / totalB - (grouping === "percentStacked" ? 1 : 15 / 35)) < 0.00001);
        }
        if (values?.[0]?.[1] === 0) assert.equal(totalB, 0);
        else assert.ok(Math.abs(length(b!) / totalB - 4 / 7) < 0.00001);
        const text = pdf.extractText();
        assert.equal(text.includes("%"), grouping === "percentStacked");
        if (grouping === "percentStacked") for (const tick of ["0%", "20%", "40%", "60%", "80%", "100%"])
          assert.ok(text.includes(tick), text);
        assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), input);
      } finally { await fs.destroy(); }
    });
  }
}

for (const mode of ["budget", "cancel"] as const) it(`preserves percentage-chart source and destination on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel chart export");
  const previous = encoder.encode("previous PDF");
  await writeFuseFile(fs, "/deck.pptx", original); await writeFuseFile(fs, "/deck.pdf", previous);
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof target.publish>>) => { controller.abort(failure); return target.publish!(...args); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/deck.pptx"], { filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/deck.pptx"), original);
    assert.deepEqual(await readFuseFile(fs, "/deck.pdf"), previous);
  } finally { await fs.destroy(); }
});
