import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}>${properties ? `<style:paragraph-properties ${properties}/>` : ""}</style:style>`;
const document = (body: string, automatic = "", styles = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
  } finally { await fs.destroy(); }
}

function rows(output: Uint8Array) {
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, page) => {
    const lines = new Map<number, ReturnType<ReturnType<typeof pdf.getPage>["evaluateDisplayList"]>["glyphs"][number][]>();
    for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    return [...lines.values()];
  });
}

it(`wraps inherited right margins and explicit zero with left margins (command)`, async () => {
  const text = Array(70).fill("wrapping").join(" ");
  const input = document(["Plain", "Child", "Child", "Zero", "Both"].map(name => `<text:p text:style-name="${name}">${text}</text:p>`).join(""),
    style("Child", "", "Parent") + style("Zero", 'fo:margin-right="0pt"', "Parent") + style("Both", 'fo:margin-left="36pt"', "Parent"),
    style("Parent", 'fo:margin-right="1in"'));
  const {result, diagnostic, output} = await convert(input, "command");
  assert.equal(result.exitCode, 0, diagnostic);
  const lines = rows(output).flat();
  const groups: typeof lines[] = [];
  let index = 0;
  for (const [left, right] of [[0, 0], [0, 72], [0, 72], [0, 0], [36, 72]]) {
    const group: typeof lines = [];
    let words = 0;
    while (words < 70) {
      const line = lines[index++]!;
      assert.ok(line, "all paragraph words survive wrapping");
      assert.ok(Math.abs(line[0]!.bbox[0] - (54.1 + left!)) < 0.02);
      assert.ok(line.at(-1)!.bbox[2] <= 558.1 - right! + 0.02);
      words += line.map(g => g.unicode).join("").trimEnd().split(" ").length;
      group.push(line);
    }
    assert.equal(group.map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
    groups.push(group);
  }
  assert.equal(index, lines.length);
  assert.ok(groups[1]!.length > groups[0]!.length);
  assert.equal(groups[2]!.length, groups[1]!.length);
  assert.equal(groups[3]!.length, groups[0]!.length);
});

it("uses default right margins across page overflow without losing words", async () => {
  const text = Array(600).fill("wrapping").join(" ");
  const defaults = '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-right="216pt"/></style:default-style>';
  const narrowed = await convert(document(`<text:p>${text}</text:p>`, "", defaults), "command");
  const reset = await convert(document(`<text:p text:style-name="Zero">${text}</text:p>`, style("Zero", 'fo:margin-right="0pt"'), defaults), "command");
  assert.equal(narrowed.result.exitCode, 0, narrowed.diagnostic);
  assert.equal(reset.result.exitCode, 0, reset.diagnostic);
  const pages = rows(narrowed.output);
  assert.ok(pages.length > rows(reset.output).length);
  assert.equal(pages.flat().map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
  for (const page of pages) for (const line of page) {
    assert.equal(line[0]!.bbox[0], 54.1);
    assert.ok(line.at(-1)!.bbox[2] <= 342.12);
    assert.ok(line[0]!.baselineY >= 54);
  }
});

it("matches recorded WASM right-margin wrapping for the supplied fixture", async () => {
  const outputs = [];
  for (const name of ["plain", "right-margin"]) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-right-margin/odt-paragraph-wrap-${name}.odt`, import.meta.url)));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const lines = rows(output).flat();
    assert.ok(lines.every(line => Math.abs(line[0]!.bbox[0] - 54.1) < 0.15));
    outputs.push(lines.map(line => line.map(g => g.unicode).join("").trimEnd()));
  }
  assert.ok(outputs[0]![0]!.trimEnd().endsWith("eight nine"));
  // Recorded LibreOffice WASM lines, with trailing layout spaces removed.
  assert.deepEqual(outputs[1], [
    "One two three four five six seven eight nine ten. One two three four five six seven",
    "eight nine ten. One two three four five six seven eight nine ten. One two three",
    "four five six seven eight nine ten. One two three four five six seven eight nine ten."
  ]);
  assert.equal(outputs[1]!.join(" "), outputs[0]!.join(" "));
});
it("preserves the previous output on invalid right margin", async () => {
  const previous = encode("previous PDF");
  const {result, output} = await convert(document('<text:p text:style-name="Bad">Alpha</text:p>', style("Bad", 'fo:margin-right="bad"')), "command", previous);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(output, previous);
});
for (const failure of ["input limit", "output limit", "cancel"] as const) {
  it(`right-margin ODT preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document('<text:p text:style-name="Center">Centered</text:p>', style("Center", 'fo:margin-right="18pt"')), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel ODT PDF");
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}
