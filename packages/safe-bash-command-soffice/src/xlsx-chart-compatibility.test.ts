import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0),
// chart2/qa/extras/data/xlsx/column-style.xlsx, unchanged; SHA256:
// af1018c6fbcefc8e261d2a8451dbbfbacf83125aab9755219f411ab08649bbba.
const original = readFileSync(new URL("./fixtures/column-style.xlsx", import.meta.url));
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function input(compact: boolean, variant: string): Uint8Array {
  const entries = readZipArchiveEntries(original);
  const serialize = (node: XmlElement): string => {
    if (node.localName === "AlternateContent" && variant.startsWith("style")) return `<c:style val="${variant.slice(5)}"/>`;
    let content = node.content.map(c => c.kind === "element" ? serialize(c) : escape(c.text)).join("");
    if (node.localName === "ser" && variant === "red") content += '<c:spPr><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></c:spPr>';
    if (node.localName === "c" && variant === "live" && node.attributes.some(a => a.name === "r" && a.value === "B3")) content = "<v>8</v>";
    if (compact && ["from", "to"].includes(node.localName)) content = `<xdr:col>${node.localName === "from" ? 0 : 7}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${node.localName === "from" ? 13 : 29}</xdr:row><xdr:rowOff>0</xdr:rowOff>`;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).join("")}>${content}</${node.name}>`;
  };
  for (const path of ["xl/charts/chart1.xml", "xl/worksheets/sheet1.xml", "xl/drawings/drawing1.xml"])
    entries.set(path, encode(serialize(parseXml(decode(entries.get(path)!)))));
  return createStoredZipArchive(Object.fromEntries(entries));
}

for (const compact of [false, true]) it(`resolves chart style compatibility fallback (${compact ? "compact" : "original"} anchor)`, async () => {
  let fallback: Uint8Array | undefined;
  let firstBarHeight = 0;
  for (const variant of ["fallback", "style36", "style10", "style11", "red", "live"]) {
    const source = input(compact, variant), args = ["--convert-to", "pdf", "/input.xlsx"];
    let reference: Uint8Array | undefined;
    // The renderer is shared; keep API parity for the fallback at both anchor sizes.
    for (const route of variant === "fallback" ? ["bytes", "file", "command"] : ["bytes"]) {
      const sentinel = encode("QA destination sentinel");
      const files = new Map([["/input.xlsx", source], ["/input.pdf", sentinel]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.xlsx", source); await writeFuseFile(fs, "/input.pdf", sentinel);
      let stderr = "";
      const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += decode(bytes); } } };
      const result = route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
        : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.equal("stderr" in result ? result.stderr : stderr, "");
      assert.deepEqual(files.get("/input.xlsx"), source);
      assert.deepEqual(await readFuseFile(fs, "/input.xlsx"), source);
      const output = route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
      if (reference) assert.ok(Buffer.from(output).equals(reference), "all APIs produce identical PDFs");
      reference = output;
      if (route !== "bytes") continue;
      if (variant === "fallback") fallback = output;
      if (variant === "style36") assert.ok(Buffer.from(output).equals(fallback!), "AlternateContent matches its direct fallback style");
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, compact ? 1 : 2);
      for (const value of ["3", "4", "5", "6", "7", ...(variant === "live" ? ["8"] : [])]) assert.ok(pdf.extractText().includes(value));
      const image = pdf.getPage(0).evaluateDisplayList().images[0]!;
      assert.ok(image, "chart remains present");
      // Native uses theme accent2 for style36 and accent1 for single-series styles10/11.
      const color = variant === "red" ? [255, 0, 0] : variant.startsWith("style1") ? [68, 114, 196] : [237, 125, 49];
      const pixels = image.decodedRgba!, columns = new Map<number, number>();
      for (let i = 0; i < pixels.length; i += 4) if (color.every((value, channel) => Math.abs(pixels[i + channel]! - value) <= 1)) {
        const column = i / 4 % image.width;
        columns.set(column, (columns.get(column) ?? 0) + 1);
      }
      assert.ok(columns.size > 20, `${variant}: bars use ${color}`);
      const height = columns.get(Math.min(...columns.keys()))!;
      if (variant === "fallback") firstBarHeight = height;
      if (variant === "live") assert.ok(height > firstBarHeight * 1.5, "B3 changes the first bar while retaining the style");
    }
  }
});

it("keeps synchronous chart PDF conversion unsupported without replacing the destination", () => {
  const sentinel = encode("QA destination sentinel");
  const files = new Map([["/input.xlsx", original], ["/input.pdf", sentinel]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous runSofficeCli API"));
  assert.deepEqual(files.get("/input.pdf"), sentinel);
});
