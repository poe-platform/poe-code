import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, PdfPage } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/xlsx/secondary_axis_title_default_rotation.xlsx, unchanged.
// SHA256: 08d9d76112aa7938db8422d86f18e833e05361af27d92b9ca67e1aaba4d5cdec.
const original = readFileSync(new URL("./fixtures/secondary-axis.xlsx", import.meta.url));

it("exports independent line axes, keeps their titles and reads live cells through both APIs", async t => {
  const paths = t.mock.method(PdfPage.prototype, "drawPath");
  const texts = t.mock.method(PdfPage.prototype, "drawText");
  let baseline: Parameters<PdfPage["drawPath"]>[0][] = [];
  for (const variant of ["original", "edited", "primary", "secondary"]) {
    const entries = readZipArchiveEntries(original), decode = new TextDecoder(), encode = new TextEncoder();
    if (variant === "edited") {
      const path = "xl/worksheets/sheet1.xml";
      const xml = decode.decode(entries.get(path));
      const start = xml.indexOf('<c r="C5"'), end = xml.indexOf("</c>", start);
      assert.ok(start >= 0 && end > start);
      entries.set(path, encode.encode(xml.slice(0, start) + xml.slice(start, end).replace("<v>1</v>", "<v>40</v>") + xml.slice(end)));
    }
    if (variant === "primary" || variant === "secondary") {
      const path = "xl/charts/chart1.xml", xml = decode.decode(entries.get(path));
      const first = xml.indexOf("<c:lineChart>"), start = variant === "secondary" ? first : xml.indexOf("<c:lineChart>", first + 1);
      const end = xml.indexOf("</c:lineChart>", start) + "</c:lineChart>".length;
      entries.set(path, encode.encode(xml.slice(0, start) + xml.slice(end)));
    }
    const input = variant === "original" ? original : createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    for (const route of ["async", "command"]) {
      paths.mock.resetCalls(); texts.mock.resetCalls();
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.xlsx"];
      let stderr = "";
      const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += decode.decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      assert.equal(PdfDocument.load(output).pageCount, 2);
      const lines = paths.mock.calls.filter(call => call.arguments[0].length === 4 && call.arguments[1]?.strokeWidth === 1.5).map(call => call.arguments[0]);
      assert.equal(lines.length, variant === "primary" ? 2 : variant === "secondary" ? 1 : 3);
      const title = texts.mock.calls.find(call => call.arguments[0] === "Title 2");
      assert.equal(Boolean(title), variant !== "primary", "orphaned axes do not supply titles");
      if (title) {
        assert.equal(title.arguments[1]?.rotateRadians, Math.PI / 2);
        assert.ok(title.arguments[1]!.x! > Math.max(...lines.flatMap(line => line.map(point => "x" in point ? point.x : 0))));
      }
      if (variant === "original") {
        baseline = lines;
        const leftTick = texts.mock.calls.find(call => call.arguments[0] === "6");
        const rightTick = texts.mock.calls.find(call => call.arguments[0] === "4.5");
        assert.ok(leftTick && rightTick, "primary spans 0..6 and secondary spans 0..4.5");
        assert.ok(leftTick.arguments[1]!.x! < rightTick.arguments[1]!.x!);
        assert.notDeepEqual(lines[0], lines[1], "secondary and primary values have distinct scales");
      }
      if (variant === "edited") {
        assert.notDeepEqual(lines[0], baseline[0], "C5 changes the secondary line");
        assert.deepEqual(lines.slice(1).map(line => line.map(point => "y" in point ? point.y : 0)),
          baseline.slice(1).map(line => line.map(point => "y" in point ? point.y : 0)), "C5 does not change the primary scale");
      }
      const labels = texts.mock.calls.map(call => call.arguments[0]);
      for (const label of variant === "primary" ? ["col2", "col3"] : variant === "secondary" ? ["col1"] : ["col1", "col2", "col3"])
        assert.ok(labels.includes(label));
    }
  }
});
