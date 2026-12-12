import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
  } finally {await fs.destroy();}
}
async function render(rtf: string, format: "html" | "text") {
  let result = "";
  for await (const bytes of renderRtf(toByteSource(rtf), {format, signal: new AbortController().signal})) result += new TextDecoder().decode(bytes);
  return result;
}
async function inspect(rtf: string, body: string, runs: readonly (readonly [string, number])[]) {
  assert.equal((await render(rtf, "text")).trim(), body, "footer stays outside the body");
  const start = rtf.indexOf("{\\footer");
  assert.ok(start >= 0);
  let depth = 0, end = start;
  for (; end < rtf.length; end++) {
    if (rtf[end] === "\\") {end++; continue;}
    if (rtf[end] === "{") depth++;
    if (rtf[end] === "}" && --depth === 0) break;
  }
  assert.equal(depth, 0);
  assert.equal(rtf.indexOf("{\\footer", end), -1);
  const footer = rtf.slice(start + "{\\footer".length, end);
  const html = await render(rtf.slice(0, start) + "{" + footer + "}}", "html");
  for (const [text, size] of runs) {
    assert.ok(footer.includes(`\\fs${size * 2} `), footer);
    assert.ok(html.includes(`font-size:${size}pt">${text}</span>`), html);
  }
  return rtf.slice(end + 1);
}
for (const route of ["command", "file"] as const) {
  it(`preserves supplied 24pt and 11pt RTF footer sizes without changing the body (${route})`, async () => {
    const bodies = [];
    // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2):
    // these RTF footers reopen at 24pt and 11pt respectively.
    for (const [fixture, size] of [["size24", 24], ["arial11", 11]] as const) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-${fixture}.odt`, import.meta.url)));
      bodies.push(await inspect(await convert(input, route), "BODY marker", [["FOOTER marker", size]]));
    }
    assert.equal(bodies[0], bodies[1]);
  });
  it(`preserves inherited footer sizes and restores nested overrides (${route})`, async () => {
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
        <style:default-style style:family="paragraph"><style:text-properties fo:font-size="11pt"/></style:default-style>
        <style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style>
        <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Large"/>
        <style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="10.5pt"/></style:style>
        <style:style style:name="Large" style:family="text"><style:text-properties fo:font-size="24pt"/></style:style>
      </office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>
        <text:p text:style-name="Child">A<text:span text:style-name="Small">B<text:span text:style-name="Large">C</text:span>D</text:span>E</text:p><text:p>F</text:p>
      </style:footer></style:master-page></office:master-styles></office:document-styles>`)
    });
    await inspect(await convert(input, route), "BODY", [["A", 24], ["B", 10.5], ["C", 24], ["D", 10.5], ["E", 24], ["F", 11]]);
  });
}
