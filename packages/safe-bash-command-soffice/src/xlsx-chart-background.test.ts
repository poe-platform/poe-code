import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

for (const native of [false, true]) it(`paints XLSX chart-space gradient and solid controls through both APIs (native export: ${native})`, async () => {
  const files = new Map<string, Uint8Array>([["/input.ods", readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url))]]);
  assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/input.ods"], files)).exitCode, 0);
  const original = native ? readFileSync(new URL("./fixtures/normal-column-chart-libreoffice.xlsx", import.meta.url)) : files.get("/input.xlsx")!;
  for (const solid of [false, true]) {
    const entries = readZipArchiveEntries(original);
    if (solid) for (const [path, bytes] of entries) {
      if (!path.startsWith("xl/charts/") || !path.endsWith(".xml")) continue;
      const xml = new TextDecoder().decode(bytes), start = xml.lastIndexOf("<a:gradFill"), end = xml.indexOf("</a:gradFill>", start);
      if (!xml.includes("<c:chartSpace")) continue;
      assert.ok(start >= 0 && end > start);
      entries.set(path, new TextEncoder().encode(xml.slice(0, start) + '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>' + xml.slice(end + "</a:gradFill>".length)));
    }
    const input = createStoredZipArchive(Object.fromEntries(entries));
    let reference: Uint8Array | undefined;
    for (const route of ["buffered", "command"]) {
      files.set("/input.xlsx", input);
      const fs = new MemoryFileSystem();
      await fs.writeFile("/input.xlsx", input);
      const args = ["--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "buffered" ? files.get("/input.pdf")! : await fs.readFile("/input.pdf");
      if (reference) assert.deepEqual(output, reference);
      reference = output;
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < pdf.pageCount; page++) {
        const image = pdf.getPage(page).evaluateDisplayList().images[0]!;
        const pixels = image.decodedRgba!, shades = new Set<number>();
        let background = 0, series = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
          if (solid ? r === 255 && g === 0 && b === 0 : r >= 78 && r <= 138 && g >= 154 && g <= 226 && b >= 6 && b <= 52) {
            background++; shades.add(g);
          }
          if (r === 255 && g === 0 && b === 127) series++;
        }
        assert.ok(background > pixels.length / 8, "background shows through the transparent plot and around the chart");
        if (!solid) assert.ok(shades.size > 30, "green gradient varies across the chart");
        assert.ok(series > 100, "series remain above the background");
      }
    }
  }
});
