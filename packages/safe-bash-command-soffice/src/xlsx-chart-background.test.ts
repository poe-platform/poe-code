import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli } from "./index.js";

it("paints XLSX chart-space fills through both APIs without covering the plot, series or labels", async () => {
  // Unmodified LibreOffice normal_column_chart.ods; SHA256:
  // 99fb5e2958e3427f2064778a5e72982a42b48bce84a1e33bda501d0d9596ede3
  const files = new Map([["/input.ods", readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url)) as Uint8Array]]);
  const exported = await runSofficeCli(["--convert-to", "xlsx", "/input.ods"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const original = readZipArchiveEntries(files.get("/input.xlsx")!);
  const xml = new TextDecoder().decode(original.get("xl/charts/odf1-1.xml")!);
  const shape = parseXml(xml).children.find(node => node.localName === "spPr")!;
  assert.ok(shape.children.some(node => node.localName === "gradFill"));
  const start = xml.lastIndexOf("<a:gradFill"), end = xml.indexOf("</a:gradFill>", start) + "</a:gradFill>".length;
  assert.ok(start >= 0 && end > start);
  const pictures = new Map<string, Uint8Array>();
  for (const mode of ["red", "blue", "none", "plot"]) {
    const entries = new Map(original);
    const replacement = mode === "none" ? "<a:noFill/>" : `<a:solidFill><a:srgbClr val="${mode === "blue" ? "0000FF" : "FF0000"}"/></a:solidFill>`;
    let control = xml.slice(0, start) + replacement + xml.slice(end);
    if (mode === "plot") {
      const plotStart = control.indexOf("<c:plotArea>"), plotEnd = control.indexOf("</c:plotArea>");
      const plot = control.slice(plotStart, plotEnd);
      const shapeStart = plot.lastIndexOf("<c:spPr>");
      assert.ok(shapeStart >= 0);
      const shape = plot.slice(shapeStart);
      assert.ok(shape.includes("<a:noFill/>"));
      control = control.slice(0, plotStart) + plot.slice(0, shapeStart) + shape.replace("<a:noFill/>", '<a:solidFill><a:srgbClr val="FFFF00"/></a:solidFill>') + control.slice(plotEnd);
    }
    entries.set("xl/charts/odf1-1.xml", new TextEncoder().encode(control));
    const input = createStoredZipArchive(Object.fromEntries(entries));
    let buffered: Uint8Array | undefined;
    // Keep wrapper parity on red; every fill mode retains its pixel checks.
    for (const route of mode === "red" ? ["buffered", "command"] : ["buffered"]) {
      const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const bytes = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (route === "buffered") buffered = bytes;
      else {
        assert.deepEqual(bytes, buffered, `${mode}: command and buffered PDF agree`);
        continue;
      }
      const pdf = PdfDocument.load(bytes);
      assert.equal(pdf.pageCount, 2);
      for (let page = 0; page < pdf.pageCount; page++) {
        const image = pdf.getPage(page).evaluateDisplayList().images[0]!;
        const rgba = image.decodedRgba!;
        const pixel = (x: number, y: number) => [...rgba.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 3)];
        const expected = mode === "blue" ? [0, 0, 255] : mode === "none" ? [255, 255, 255] : [255, 0, 0];
        assert.deepEqual(pixel(2, 2), expected, `${mode}: background on page ${page + 1}`);
        if (mode === "red") {
          let background = 0, series = 0;
          for (let i = 0; i < rgba.length; i += 4) {
            if (rgba[i] === 255 && rgba[i + 1] === 0 && rgba[i + 2] === 0) background++;
            if (rgba[i] === 255 && rgba[i + 1] === 0 && rgba[i + 2] === 127) series++;
          }
          assert.ok(background > rgba.length / 8, "background shows through the transparent plot and around the chart");
          assert.ok(series > 100, "series remain above the background");
        }
        if (page === 0 && route === "buffered") pictures.set(mode, rgba);
      }
    }
  }
  const red = pictures.get("red")!, blue = pictures.get("blue")!, none = pictures.get("none")!, plot = pictures.get("plot")!;
  let background = 0, foreground = 0, plotFill = 0;
  for (let i = 0; i < red.length; i += 4) {
    if (red[i] === 255 && red[i + 1] === 0 && red[i + 2] === 0) {
      background++;
      assert.deepEqual([...blue.slice(i, i + 3)], [0, 0, 255]);
      assert.deepEqual([...none.slice(i, i + 3)], [255, 255, 255]);
      if (plot[i] === 255 && plot[i + 1] === 255 && plot[i + 2] === 0) plotFill++;
    } else if ([0, 1, 2].every(c => red[i + c] === blue[i + c])) foreground++;
  }
  assert.ok(background > 10000, "canvas fill extends through transparent plot regions");
  assert.ok(foreground > 1000, "opaque series, grid and label pixels remain above the canvas");
  assert.ok(plotFill > 1000 && plotFill < background, `explicit plot fill covers only its own rectangle (${plotFill}/${background})`);
});

for (const native of [false, true]) it(`paints XLSX chart-space ${native ? "gradient and solid controls" : "gradient"} with gradient API parity (native export: ${native})`, async () => {
  const files = new Map<string, Uint8Array>([["/input.ods", readFileSync(new URL("./fixtures/normal-column-chart.ods", import.meta.url))]]);
  if (!native) assert.equal((await runSofficeCli(["--convert-to", "xlsx", "/input.ods"], files)).exitCode, 0);
  const original = native ? readFileSync(new URL("./fixtures/normal-column-chart-libreoffice.xlsx", import.meta.url)) : files.get("/input.xlsx")!;
  for (const solid of native ? [false, true] : [false]) {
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
    for (const route of solid ? ["buffered"] : ["buffered", "command"]) {
      files.set("/input.xlsx", input);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", input);
      const args = ["--convert-to", "pdf", "/input.xlsx"];
      let stderr = "";
      const result = route === "buffered" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const output = route === "buffered" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) {
        assert.deepEqual(output, reference);
        continue;
      }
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
        if (!solid) {
          assert.ok(shades.size > 30, "green gradient varies across the chart");
          if (!native) for (const [offset, color] of [
            [(2 * image.width + 2) * 4, [138, 226, 52]],
            [((image.height - 3) * image.width + image.width - 3) * 4, [78, 154, 6]]
          ] as const) {
            const actual = pixels.subarray(offset, offset + 3);
            assert.ok(actual.every((value, channel) => Math.abs(value - color[channel]!) <= 2), `gradient endpoint: ${actual}`);
          }
        }
        assert.ok(series > 100, "series remain above the background");
      }
    }
  }
});

it("resolves chart background colors from the workbook theme", async () => {
  const source = readFileSync(new URL("./fixtures/chartTitle_withTitleFormula.xlsx", import.meta.url));
  const entries = readZipArchiveEntries(source), encode = new TextEncoder(), decode = new TextDecoder();
  const theme = decode.decode(entries.get("xl/theme/theme1.xml")!);
  entries.set("xl/theme/theme1.xml", encode.encode(theme.replace('lastClr="FFFFFF"', 'lastClr="112233"')));
  const files = new Map([["/input.xlsx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  const offset = (2 * image.width + 2) * 4;
  assert.deepEqual([...image.decodedRgba!.slice(offset, offset + 3)], [17, 34, 51]);
});
