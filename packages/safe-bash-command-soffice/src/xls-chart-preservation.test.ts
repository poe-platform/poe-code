import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, readZipArchiveEntries } from "./index.js";

const original = readFileSync(new URL("./fixtures/44010-SingleChart.xls", import.meta.url));
for (const [color, route, hidden, format] of [
  ["C0C0C0", "command", false, "pdf"],
  ["C0C0C0", "command", false, "xlsx"],
  ["C0C0C0", "command", true, "pdf"],
  ["C0C0C0", "command", true, "xlsx"],
  ["FF0000", "command", false, "pdf"],
  ["FF0000", "command", false, "xlsx"],
  ["FF0000", "command", true, "pdf"],
  ["FF0000", "command", true, "xlsx"],
  ["C0C0C0", "buffered", false, "pdf"],
  ["FF0000", "buffered", true, "xlsx"],
] as const) {
  test(`preserves BIFF chart sheet (${color}, ${route}, hidden=${hidden}, ${format})`, async () => {
    const input = new Uint8Array(original); if (hidden) input[5705] = 1;
    if (color === "FF0000") { input.set([255, 0, 0], 13107); input[13119] = 10; }
    const files = new Map([["/input.xls", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.xls", input);
    const args = ["--convert-to", format, "/input.xls"];
    let stderr = "";
    const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "buffered" ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    const checkPdf = (bytes: Uint8Array) => {
      const pdf = PdfDocument.load(bytes);
      assert.equal(pdf.pageCount, hidden ? 1 : 2);
      if (hidden) return;
      const image = pdf.getPage(1).evaluateDisplayList().images[0]!;
      const rgb = color === "FF0000" ? [255, 0, 0] : [192, 192, 192];
      let matching = 0;
      for (let i = 0; i < image.decodedRgba!.length; i += 4)
        if (rgb.every((value, channel) => image.decodedRgba![i + channel] === value)) matching++;
      assert.ok(matching > image.width * image.height / 4, "plot rectangle retains its fill");
    };
    if (format === "pdf") checkPdf(output);
    else {
      const entries = readZipArchiveEntries(output), decode = (name: string) => new TextDecoder().decode(entries.get(name));
      assert.ok(decode("xl/workbook.xml").includes('name="Graph2"'));
      assert.equal(decode("xl/workbook.xml").includes('state="hidden"'), hidden);
      assert.ok(decode("xl/charts/chart2.xml").includes("lineChart"));
      assert.ok(decode("xl/charts/chart2.xml").includes(`<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr></c:plotArea>`));
      assert.ok(decode("xl/charts/chart2.xml").includes("TEST"));
      assert.ok(decode("xl/charts/chart2.xml").includes('<c:dispBlanksAs val="gap"'));
      assert.ok(decode("xl/chartsheets/_rels/sheet2.xml.rels").includes("../drawings/drawing2.xml"));
      if (route === "command") {
        await writeFuseFile(fs, "/roundtrip.xlsx", output);
        stderr = "";
        const repeated = await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--convert-to", "pdf", "/roundtrip.xlsx"]), signal: new AbortController().signal,
          stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
        assert.equal(repeated.exitCode, 0, stderr);
        checkPdf(await readFuseFile(fs, "/roundtrip.pdf"));
      } else {
        const again = new Map([["/input.xlsx", output]]);
        const pdf = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], again);
        assert.equal(pdf.exitCode, 0, pdf.stderr);
        checkPdf(again.get("/input.pdf")!);
      }
    }
  });
}
