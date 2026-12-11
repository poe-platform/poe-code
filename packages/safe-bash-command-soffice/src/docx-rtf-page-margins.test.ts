import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const paragraph = '<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Font metric marker</w:t></w:r></w:p>';
function section(left: number, right: number, top: number, bottom: number) {
  return `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="${left}" w:right="${right}" w:top="${top}" w:bottom="${bottom}" w:header="200" w:footer="300"/></w:sectPr>`;
}
function document(body: string) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix
  }).map(([name, text]) => [name, encode(text)])));
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
    return await readFuseFile(fs, "/input.rtf");
  } finally { await fs.destroy(); }
}
async function inspect(output: Uint8Array, margins: number[][], expectedText = "Font metric marker") {
  const sections: Record<string, number | undefined>[] = [];
  const signal = new AbortController().signal;
  for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "sectd") sections.push({});
    else if (["pgwsxn", "pghsxn", "marglsxn", "margrsxn", "margtsxn", "margbsxn"].includes(token.name)) sections.at(-1)![token.name] = token.parameter;
  }
  assert.deepEqual(sections, margins.map(([left, right, top, bottom]) => ({
    pgwsxn: 12240, pghsxn: 15840, marglsxn: left, margrsxn: right, margtsxn: top, margbsxn: bottom
  })));
  let text = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal})) text += new TextDecoder().decode(bytes);
  assert.equal(text.trim(), expectedText);
  if (expectedText) {
    const rtf = new TextDecoder().decode(output);
    assert.ok(rtf.includes("Arial;"), rtf);
    assert.ok(rtf.includes("\\fs24"), rtf);
  }
}
for (const route of ["command", "file"] as const) {
  for (const [name, margins] of [["72", [1440, 1440, 1440, 1440]], ["-asymmetric", [2160, 720, 1800, 1080]]] as const) {
    it(`preserves all four attached DOCX margins, Letter size, font and text (${name}, ${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtf-margins/docx-rtf-margins${name}.docx`, import.meta.url)));
      await inspect(await convert(input, route), [[...margins]]);
    });
  }
  for (const margins of [[0, 0, 0, 0], [721, 1083, 1441, 1807]]) it(`keeps zero and fractional-point DOCX margins (${margins}, ${route})`, async () => {
    await inspect(await convert(document(paragraph + section(margins[0]!, margins[1]!, margins[2]!, margins[3]!)), route), [margins]);
  });
  it(`changes margins at section boundaries (${route})`, async () => {
    const input = document(paragraph + `<w:p><w:pPr>${section(2160, 720, 1800, 1080)}</w:pPr></w:p>` + paragraph + section(1440, 1440, 1440, 1440));
    const output = await convert(input, route);
    // Empty section-ending paragraph remains present between the markers.
    await inspect(output, [[2160, 720, 1800, 1080], [1440, 1440, 1440, 1440]], "Font metric marker\n\nFont metric marker");
  });
  it(`keeps margins for an empty DOCX (${route})`, async () => {
    await inspect(await convert(document(section(2160, 720, 1800, 1080)), route), [[2160, 720, 1800, 1080]], "");
  });
}
for (const failure of ["output limit", "cancellation"] as const) it(`preserves source and previous RTF on margin conversion ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(paragraph + section(2160, 720, 1800, 1080)), previous = encode("previous RTF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.rtf", previous);
    const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally { await fs.destroy(); }
});
