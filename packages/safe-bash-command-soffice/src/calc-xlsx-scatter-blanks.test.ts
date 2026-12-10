import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice core (MPL-2.0), 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573,
// chart2/qa/extras/data/xlsx/fdo70609.xlsx.
// SHA256: 55aa5f2ee2c5814eddcdb7876d01eec23657b9031a46f49de377dbfc50ce335c.
const original = new Uint8Array(readFileSync(new URL("./fixtures/fdo70609.xlsx", import.meta.url)));
for (const variant of ["original", "uncached", "short-range", "zero", "zero-policy", "x-gap", "y-gap", "x-span", "y-span", "unpaired", "empty"]) {
  it(`preserves XLSX scatter blank pairs (${variant})`, async t => {
    const encode = new TextEncoder(), decode = new TextDecoder(), entries = readZipArchiveEntries(original);
    let chart = decode.decode(entries.get("xl/charts/chart1.xml")!);
    let sheet = decode.decode(entries.get("xl/worksheets/sheet2.xml")!);
    if (variant === "uncached") for (const tag of ["numCache", "strCache"]) while (chart.includes(`<c:${tag}>`)) {
      const start = chart.indexOf(`<c:${tag}>`), end = chart.indexOf(`</c:${tag}>`, start) + tag.length + 5;
      chart = chart.slice(0, start) + chart.slice(end);
    }
    if (variant === "short-range") chart = chart.replaceAll("$9", "$8").replaceAll('<c:ptCount val="5"/>', '<c:ptCount val="4"/>');
    if (variant === "zero") sheet = sheet.replace("</sheetData>", '<row r="9"><c r="C9"><v>0</v></c><c r="D9"><v>0</v></c></row></sheetData>');
    if (variant === "zero-policy") chart = chart.replace('dispBlanksAs val="gap"', 'dispBlanksAs val="zero"');
    if (variant.endsWith("span")) chart = chart.replace('dispBlanksAs val="gap"', 'dispBlanksAs val="span"');
    if (variant.startsWith("x-")) sheet = sheet.replace('<c r="C6"><v>2</v></c>', "");
    if (variant.startsWith("y-")) sheet = sheet.replace('<c r="D6"><v>3</v></c>', "");
    if (variant === "unpaired") sheet = sheet.replace('<c r="C6"><v>2</v></c>', "").replace('<c r="D7"><v>4</v></c>', "");
    if (variant === "empty") sheet = sheet.slice(0, sheet.indexOf("<sheetData>")) + "<sheetData/>" + sheet.slice(sheet.indexOf("</sheetData>") + 12);
    entries.set("xl/charts/chart1.xml", encode.encode(chart));
    entries.set("xl/worksheets/sheet2.xml", encode.encode(sheet));
    const source = variant === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    const paths: Parameters<PdfPage["drawPath"]>[] = [], drawPath = PdfPage.prototype.drawPath;
    t.mock.method(PdfPage.prototype, "drawPath", function (this: PdfPage, ...args: Parameters<typeof drawPath>) { paths.push(args); return drawPath.apply(this, args); });
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command"]) {
      paths.length = 0;
      const previous = encode.encode("UNCHANGED"), files = new Map([["/input.xlsx", source], ["/input.pdf", previous], ["/sentinel", previous]]), fs = createMemoryFuseFileSystem();
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      const args = ["--headless", "--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) assert.deepEqual(output, reference); reference = output;
      assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), source);
      assert.deepEqual(route === "async" ? files.get("/sentinel") : await readFuseFile(fs, "/sentinel"), previous);
      const expected = variant === "empty" ? 0 : variant === "unpaired" ? 2 : variant.includes("-gap") || variant.includes("-span") ? 3 : variant === "zero" || variant === "zero-policy" ? 5 : 4;
      assert.equal(paths.filter(([segments, options]) => segments.length === 33 && options?.fill).length, expected, "only actual paired points produce markers");
      const segments = paths.filter(([, options]) => options?.strokeWidth === 2.25).flatMap(([segments]) => segments);
      assert.equal(segments.length, expected);
      assert.deepEqual(segments.map(point => point.kind), expected === 0 ? [] : variant.endsWith("gap") || variant === "unpaired" ? ["move", "move", ...Array<string>(expected - 2).fill("line")] : ["move", ...Array<string>(expected - 1).fill("line")]);
      if (expected >= 3 && expected <= 4) {
        const points = segments.map(point => { assert.ok(point.kind === "move" || point.kind === "line"); return point; });
        const fraction = (points[1]!.x - points[0]!.x) / (points.at(-1)!.x - points[0]!.x);
        assert.ok(Math.abs(fraction - (expected === 3 ? 2 / 3 : 1 / 3)) < 1e-10, "missing coordinates retain their paired row");
      }
    }
  });
}
