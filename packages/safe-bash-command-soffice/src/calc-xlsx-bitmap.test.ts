import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

it("prints all three XLSX bitmap series and swatches through both APIs", async () => {
  const files = new Map<string, Uint8Array>([["/chart.ods", readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url))]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const original = files.get("/chart.xlsx")!;
  const pictures: Uint8Array[] = [];
  let imageWidth = 0, imageHeight = 0;
  for (const solid of [false, true]) {
    const entries = readZipArchiveEntries(original);
    const path = "xl/charts/odf1-1.xml";
    let xml = new TextDecoder().decode(entries.get(path)!);
    if (solid) for (let i = 0; i < 3; i++) {
      const start = xml.indexOf("<a:blipFill"), end = xml.indexOf("</a:blipFill>", start) + "</a:blipFill>".length;
      assert.ok(start >= 0);
      xml = xml.slice(0, start) + `<a:solidFill><a:srgbClr val="${["FF0000", "0000FF", "00FFFF"][i]}"/></a:solidFill>` + xml.slice(end);
    }
    entries.set(path, new TextEncoder().encode(xml));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    files.set("/chart.xlsx", input);
    const args = ["--convert-to", "pdf", "/chart.xlsx"];
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/chart.xlsx", input);
    let stderr = "";
    const streamed = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(streamed.exitCode, 0, stderr);
    assert.deepEqual(await filesystem.readFile("/chart.pdf"), files.get("/chart.pdf"));
    const pdf = PdfDocument.load(files.get("/chart.pdf")!);
    assert.equal(pdf.pageCount, 2);
    const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
    imageWidth = image.width; imageHeight = image.height;
    pictures.push(image.decodedRgba!);
  }
  const counts = Array.from({ length: 6 }, () => ({ black: 0, white: 0, total: 0 }));
  let magenta = 0;
  const [pattern, control] = pictures;
  for (let i = 0; i < control!.length; i += 4) {
    const r = control![i]!, g = control![i + 1]!, b = control![i + 2]!;
    if (r > 240 && g < 15 && b > 115 && b < 140) {
      magenta++;
      assert.deepEqual(pattern!.slice(i, i + 4), control!.slice(i, i + 4));
    }
    const series = r > 240 && g < 15 && b < 15 ? 0 : r < 15 && g < 15 && b > 240 ? 1 : r < 15 && g > 240 && b > 240 ? 2 : -1;
    if (series < 0) continue;
    const legend = Math.floor(i / 4 / imageWidth) > imageHeight - 112;
    const count = counts[series * 2 + Number(legend)]!;
    count.total++;
    if (pattern![i]! < 80 && pattern![i + 1]! < 80 && pattern![i + 2]! < 80) count.black++;
    if (pattern![i]! > 175 && pattern![i + 1]! > 175 && pattern![i + 2]! > 175) count.white++;
  }
  assert.ok(magenta > 1000);
  for (const [index, count] of counts.entries()) {
    assert.ok(count.total > (index % 2 ? 20 : 1000), `series ${Math.floor(index / 2)} ${index % 2 ? "swatch" : "bars"}`);
    assert.ok(count.black > count.total * 0.1 && count.white > count.total * 0.1, JSON.stringify(count));
  }
});

it("rejects unresolved and unsupported bitmap fills without replacing output", async () => {
  const files = new Map<string, Uint8Array>([["/chart.ods", readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url))]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const original = files.get("/chart.xlsx")!;
  for (const [path, before, after] of [
    ["xl/charts/odf1-1.xml", 'r:embed="rId1"', 'r:embed="missing"'],
    ["xl/charts/odf1-1.xml", 'tx="0"', 'tx="1"'],
    ["xl/charts/odf1-1.xml", 'sx="100000"', 'sx="0"'],
    ["xl/charts/odf1-1.xml", '<a:blip r:embed="rId1"/>', '<a:blip r:embed="rId1"><a:alphaModFix amt="50000"/></a:blip>'],
    ["xl/charts/_rels/odf1-1.xml.rels", 'Id="rId1"', 'Id="rId1" TargetMode="External"'],
    ["xl/charts/_rels/odf1-1.xml.rels", '../media/', '../../../escape/']
  ]) {
    const entries = readZipArchiveEntries(original);
    const xml = new TextDecoder().decode(entries.get(path!)!);
    assert.ok(xml.includes(before!), before);
    entries.set(path!, new TextEncoder().encode(xml.replace(before!, after!)));
    const input = createStoredZipArchive(Object.fromEntries(entries)), sentinel = new TextEncoder().encode("existing PDF");
    files.set("/chart.xlsx", input); files.set("/chart.pdf", sentinel);
    const args = ["--convert-to", "pdf", "/chart.xlsx"];
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 1, before);
    assert.match(result.stderr, /bitmap|relationship escapes package/);
    assert.deepEqual(files.get("/chart.pdf"), sentinel);
    assert.deepEqual(files.get("/chart.xlsx"), input);
    const filesystem = new MemoryFileSystem();
    await filesystem.writeFile("/chart.xlsx", input); await filesystem.writeFile("/chart.pdf", sentinel);
    const streamed = await runSofficeFileCli(args, { filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(streamed.exitCode, 1);
    assert.deepEqual(await filesystem.readFile("/chart.pdf"), sentinel);
  }
});
