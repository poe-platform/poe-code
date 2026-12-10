import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { readXlsx } from "@poe-code/spreadsheet-format-xlsx/xlsx";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli } from "./index.js";

const original = readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url));
const encode = (value: string) => new TextEncoder().encode(value);
const chartPath = "xl/charts/odf1-1.xml";

it("preserves all three XLSX bitmap series and swatches, solid fills, and API parity", async () => {
  const files = new Map([["/chart.ods", original as Uint8Array]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const input = files.get("/chart.xlsx")!;
  const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/chart.pdf")!;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/chart.xlsx", input);
  let stderr = "";
  const command = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/chart.xlsx"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.equal(command.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/chart.pdf"), output);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 2);
  const picture = pdf.getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(pdf.getPage(1).evaluateDisplayList().images[0]!.decodedRgba, picture.decodedRgba);
  for (let series = 0; series < 3; series++) {
    const entries = readZipArchiveEntries(input), xml = new TextDecoder().decode(entries.get(chartPath)!);
    let start = -1;
    for (let index = 0; index <= series; index++) start = xml.indexOf("<a:blipFill", start + 1);
    const end = xml.indexOf("</a:blipFill>", start) + "</a:blipFill>".length;
    assert.ok(start >= 0 && end > start);
    entries.set(chartPath, encode(xml.slice(0, start) + '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>' + xml.slice(end)));
    files.set("/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries)));
    const controlResult = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
    assert.equal(controlResult.exitCode, 0, controlResult.stderr);
    const control = PdfDocument.load(files.get("/chart.pdf")!).getPage(0).evaluateDisplayList().images[0]!.decodedRgba!;
    const bitmap = picture.decodedRgba!;
    for (const legend of [false, true]) {
      let total = 0, black = 0, white = 0, magenta = 0;
      for (let i = 0; i < control.length; i += 4) {
        if (control[i] === 255 && control[i + 1] === 0 && control[i + 2] === 127) {
          magenta++;
          assert.deepEqual(bitmap.subarray(i, i + 4), control.subarray(i, i + 4));
        }
        if ((Math.floor(i / 4 / picture.width) > picture.height - 100) !== legend) continue;
        if (control[i] !== 255 || control[i + 1] !== 0 || control[i + 2] !== 0) continue;
        total++;
        if (bitmap[i]! < 80 && bitmap[i + 1]! < 80 && bitmap[i + 2]! < 80) black++;
        if (bitmap[i]! > 175 && bitmap[i + 1]! > 175 && bitmap[i + 2]! > 175) white++;
      }
      assert.ok(magenta > 1000, "solid magenta series survives");
      assert.ok(total > (legend ? 50 : 1000), "red control identifies the series fill");
      assert.ok(black > total * 0.05 && white > total * 0.05, `series ${series} ${legend ? "swatch" : "bars"} retains black and white pixels (${black}/${white}/${total})`);
    }
  }
});

it("rejects unusable XLSX bitmap fills without replacing output", async () => {
  const files = new Map([["/chart.ods", original as Uint8Array]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const input = files.get("/chart.xlsx")!;
  for (const [path, before, after] of [
    [chartPath, 'r:embed="rId1"', 'r:embed="missing"'],
    [chartPath, 'sx="100000"', 'sx="0"'],
    [chartPath, 'sx="100000"', 'sx="1"'],
    [chartPath, 'tx="0"', 'tx="1"'],
    [chartPath, 'algn="ctr"', 'algn="unknown"'],
    [chartPath, '<a:tile ', '<a:srcRect l="50000"/><a:tile '],
    [chartPath, '<a:tile ', '<a:tile flip="x" '],
    [chartPath, '<a:blip r:embed="rId1"/>', '<a:blip r:embed="rId1"><a:grayscl/></a:blip>'],
    ["xl/charts/_rels/odf1-1.xml.rels", 'Target="../media/', 'TargetMode="External" Target="../media/'],
    ["xl/charts/_rels/odf1-1.xml.rels", 'Target="../media/', 'Target="../../../outside/']
  ]) {
    const entries = readZipArchiveEntries(input), xml = new TextDecoder().decode(entries.get(path!)!);
    assert.ok(xml.includes(before!), before);
    entries.set(path!, encode(xml.replace(before!, after!)));
    files.set("/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries)));
    const previous = encode("previous PDF"); files.set("/chart.pdf", previous);
    const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
    assert.notEqual(result.exitCode, 0, `${before}: ${result.stderr}`);
    assert.deepEqual(files.get("/chart.pdf"), previous);
  }
});

it("bounds retained XLSX chart image bytes and work", async () => {
  const files = new Map([["/chart.ods", original as Uint8Array]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const entries = readZipArchiveEntries(files.get("/chart.xlsx")!);
  entries.set("xl/media/odf1-1-1.png", new Uint8Array(100000));
  const input = createStoredZipArchive(Object.fromEntries(entries));
  for (const limits of [{ workbookTextBytes: 150000 }, { workbookWork: 20000 }]) {
    await assert.rejects(readXlsx(input, { signal: new AbortController().signal, own() {},
      environment: { env: {}, locale: "C", timezone: "UTC" }, limits: { ...defaultSsconvertLimits, ...limits } }),
    { code: "resource-limit" });
  }
});

it("rejects missing, corrupt and oversized bitmap payloads without replacing output", async () => {
  const files = new Map([["/chart.ods", original as Uint8Array]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/chart.ods"], files)).exitCode, 0);
  const input = files.get("/chart.xlsx")!;
  for (const variant of ["missing", "corrupt", "oversized"]) {
    const entries = readZipArchiveEntries(input), path = "xl/media/odf1-1-1.png";
    if (variant === "missing") entries.delete(path);
    if (variant === "corrupt") entries.set(path, encode("not an image"));
    if (variant === "oversized") {
      const bytes = entries.get(path)!.slice(), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      view.setUint32(16, 100000); view.setUint32(20, 100000);
      entries.set(path, bytes);
    }
    files.set("/chart.xlsx", createStoredZipArchive(Object.fromEntries(entries)));
    const previous = encode("previous PDF"); files.set("/chart.pdf", previous);
    const result = await runSofficeCli(["--convert-to", "pdf", "/chart.xlsx"], files);
    assert.notEqual(result.exitCode, 0, variant);
    if (variant === "oversized") assert.ok(result.stderr.includes("pixel limit"), result.stderr);
    assert.deepEqual(files.get("/chart.pdf"), previous);
  }
});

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
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/chart.xlsx", input);
    let stderr = "";
    const streamed = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(streamed.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(filesystem, "/chart.pdf"), files.get("/chart.pdf"));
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
    const filesystem = createMemoryFuseFileSystem();
    await writeFuseFile(filesystem, "/chart.xlsx", input); await writeFuseFile(filesystem, "/chart.pdf", sentinel);
    const streamed = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
    assert.equal(streamed.exitCode, 1);
    assert.deepEqual(await readFuseFile(filesystem, "/chart.pdf"), sentinel);
  }
});
