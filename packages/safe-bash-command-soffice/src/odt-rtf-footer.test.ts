import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { renderRtf } from "safe-bash-command-unrtf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string, body = '<text:p>BODY marker</text:p>', header = "", styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Next" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout">${header}${footer}</style:master-page></office:master-styles></office:document-styles>`)
  });
}
async function visible(rtf: string) {
  let text = "";
  for await (const bytes of renderRtf(toByteSource(rtf), {format: "text", signal: new AbortController().signal})) text += new TextDecoder().decode(bytes);
  return text.split("\n").map(line => line.trim()).filter(Boolean);
}
async function inspect(output: Uint8Array, body: string[], footer?: string[], footerHtml?: string) {
  const rtf = new TextDecoder().decode(output);
  assert.deepEqual(await visible(rtf), body, "footer must not enter the body");
  const start = rtf.indexOf("{\\footer");
  if (!footer) { assert.equal(start, -1); return; }
  assert.ok(start >= 0, "ordinary RTF footer destination is present");
  let depth = 0, end = start;
  for (; end < rtf.length; end++) {
    if (rtf[end] === "\\") { end++; continue; }
    if (rtf[end] === "{") depth++;
    if (rtf[end] === "}" && --depth === 0) break;
  }
  assert.equal(depth, 0);
  const story = rtf.slice(0, start) + "{" + rtf.slice(start + "{\\footer".length, end) + "}}";
  assert.deepEqual(await visible(story), footer);
  if (footerHtml !== undefined) {
    let html = "";
    for await (const bytes of renderRtf(toByteSource(story), {format: "html", signal: new AbortController().signal})) html += new TextDecoder().decode(bytes);
    const posture = (source: string) => {
      const result: [string, boolean][] = [];
      const visit = (node: DefaultTreeAdapterTypes.Node, italic = false) => {
        if ("tagName" in node && node.tagName === "em") italic = true;
        if ("value" in node) for (const character of node.value) result.push([character, italic]);
        if ("childNodes" in node) for (const child of node.childNodes) visit(child, italic);
      };
      visit(parseFragment(source));
      return result;
    };
    assert.deepEqual(posture(html), posture(footerHtml));
  }
  assert.equal(rtf.indexOf("{\\footer", end), -1, "one repeating footer story");
  return story;
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  await mkdirFusePath(fs, "/output");
  await writeFuseFile(fs, "/output/input.rtf", encode("previous output"));
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return readFuseFile(fs, "/output/input.rtf");
}
for (const route of ["command", "file"] as const) {
  for (const italic of [false, true]) it(`retains supplied footer posture (italic=${italic}, ${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-${italic ? "italic" : "arial11"}.odt`, import.meta.url)));
    await inspect(await convert(input, route), ["BODY marker"], ["FOOTER marker"], italic ? "<p><em>FOOTER marker</em></p>" : "<p>FOOTER marker</p>");
  });
  it(`restores upright footer runs and keeps inherited italic out of the body (${route})`, async () => {
    const input = document('<style:footer><text:p text:style-name="Italic">Italic<text:span text:style-name="Upright">Upright</text:span>Italic</text:p><text:p>Plain</text:p></style:footer>', undefined, undefined,
      '<style:style style:name="Italic" style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:style><style:style style:name="Upright" style:family="text"><style:text-properties fo:font-style="normal"/></style:style>');
    await inspect(await convert(input, route), ["BODY marker"], ["ItalicUprightItalic", "Plain"], "<p><em>Italic</em>Upright<em>Italic</em></p><p>Plain</p>");
  });
  // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2)
  // reopens these footers as LiberationSerif 11pt and LiberationSans 11pt.
  for (const [name, family] of [["times11", "Times New Roman"], ["arial11", "Arial"]]) {
    it(`preserves the supplied ${family} footer font (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-footer-${name}.odt`, import.meta.url)));
      const footer = await inspect(await convert(input, route), ["BODY marker"], ["FOOTER marker"]);
      let html = "";
      for await (const bytes of renderRtf(toByteSource(footer!), {format: "html", signal: new AbortController().signal})) html += new TextDecoder().decode(bytes);
      assert.ok(html.includes(`font-family:&#39;${family}&#39;;font-size:11pt">FOOTER marker</span>`), html);
    });
  }
  it(`restores inherited footer families after adjacent and nested overrides (${route})`, async () => {
    const styles = `<style:style style:name="Serif" style:family="paragraph"><style:text-properties fo:font-family="Times New Roman" fo:font-size="11pt"/></style:style>
      <style:style style:name="Inherited" style:family="paragraph" style:parent-style-name="Serif"/>
      <style:style style:name="Sans" style:family="text"><style:text-properties fo:font-family="Arial"/></style:style>
      <style:style style:name="Mono" style:family="text"><style:text-properties fo:font-family="Courier New"/></style:style>`;
    const input = document('<style:footer><text:p text:style-name="Inherited">A<text:span text:style-name="Sans">B<text:span text:style-name="Mono">C</text:span>D</text:span>E</text:p><text:p text:style-name="Inherited">F</text:p></style:footer>', undefined, undefined, styles);
    const footer = await inspect(await convert(input, route), ["BODY marker"], ["ABCDE", "F"]);
    let html = "";
    for await (const bytes of renderRtf(toByteSource(footer!), {format: "html", signal: new AbortController().signal})) html += new TextDecoder().decode(bytes);
    for (const [text, family] of [["A", "Times New Roman"], ["B", "Arial"], ["C", "Courier New"], ["D", "Arial"], ["E", "Times New Roman"], ["F", "Times New Roman"]])
      assert.ok(html.includes(`font-family:&#39;${family}&#39;;font-size:11pt">${text}</span>`), html);
  });
  it(`preserves the supplied ODT footer as a separate RTF story (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-docx-footer.odt", import.meta.url)));
    await inspect(await convert(input, route), ["BODY marker"], ["FOOTER marker"]);
  });
  // LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reopens
  // this field as 2 on both pages, then 3 or 1 when the RTF page count changes.
  it(`retains the supplied total-page footer field as an editable NUMPAGES field (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-footer-count.odt", import.meta.url)));
    const output = await convert(input, route);
    const footer = await inspect(output, ["First page", "Second page"], ["Total: 1"]);
    assert.ok(footer!.includes("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt 1}}"), footer);
    assert.equal(new TextDecoder().decode(output).split("\\page\n").length - 1, 1);
  });
  it(`keeps adjacent total-page fields in the footer and discards stale cached values (${route})`, async () => {
    const input = document('<style:footer><text:p><text:page-count>99</text:page-count>/<text:page-count>88</text:page-count> total</text:p></style:footer>');
    const footer = await inspect(await convert(input, route), ["BODY marker"], ["1/1 total"]);
    assert.equal(footer!.split("{\\field{\\*\\fldinst NUMPAGES}{\\fldrslt 1}}").length - 1, 2);
  });
  it(`retains one repeating footer across an explicit two-page body (${route})`, async () => {
    const input = document('<style:footer><text:p>FOOTER marker</text:p></style:footer>', '<text:p>First page</text:p><text:p text:style-name="Next">Second page</text:p>');
    const output = await convert(input, route);
    await inspect(output, ["First page", "Second page"], ["FOOTER marker"]);
    assert.equal(new TextDecoder().decode(output).split("\\page\n").length - 1, 1);
  });
  it(`preserves footer paragraphs, entities and Unicode independently of the header (${route})`, async () => {
    const input = document('<style:footer><text:p>Footer {back\\slash} &amp; &lt;é&gt; <text:span>世界</text:span></text:p><text:p>Second line</text:p></style:footer>', '<text:p>BODY marker</text:p>', '<style:header><text:p>HEADER marker</text:p></style:header>');
    await inspect(await convert(input, route), ["BODY marker"], ["Footer {back\\slash} & <é> 世界", "Second line"]);
  });
  for (const footer of ["", '<style:footer style:display="false"><text:p>Hidden footer</text:p></style:footer>']) {
    it(`omits absent or hidden footers (${route}, ${footer ? "hidden" : "absent"})`, async () => {
      await inspect(await convert(document(footer), route), ["BODY marker"]);
    });
  }
}
for (const mode of ["cancel publication", "output limit"] as const) it(`preserves footer source and existing destination on ${mode}`, async () => {
  const input = document('<style:footer><text:p>FOOTER marker</text:p></style:footer>'), previous = encode("previous output");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.odt", input);
  await writeFuseFile(fs, "/input.rtf", previous);
  let publishing = false;
  const operation = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
    filesystem: mode === "cancel publication" ? {...fs, async publish(...args) { publishing = true; controller.abort(); return fs.publish!(...args); }} : fs,
    signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation);
  assert.equal(publishing, mode === "cancel publication");
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
});
