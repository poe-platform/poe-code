import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";

const encode = (value: string) => new TextEncoder().encode(value);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(footer: string, styles: string) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.rtf", encode("previous output"));
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, "/input.rtf");
  } finally {await fs.destroy();}
}
async function inspect(bytes: Uint8Array, footer: [string, boolean][]) {
  let body = "";
  for await (const chunk of renderRtf(toByteSource(bytes), {format: "text", signal: new AbortController().signal})) body += new TextDecoder().decode(chunk);
  assert.equal(body.trim(), "BODY marker", "footer remains a separate story");
  assert.equal(new TextDecoder().decode(bytes).split("{\\footer").length, 2);
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const actual: [string, boolean | "double"][] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") for (const char of event.value) if (char.trim()) actual.push([char, event.strike]);
    step = parser.next(value);
  }
  assert.deepEqual(actual, [...footer, ["BODY marker", false] as [string, boolean]].flatMap(([text, strike]) => [...text].filter(char => char.trim()).map(char => [char, strike])));
}
for (const route of ["command", "file"] as const) {
  // Recorded LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2):
  // the strike fixture exports editable single strike; the Arial control has none.
  for (const [fixture, strike] of [["odt-footer-strike/odt-footer-strike", true], ["odt-footer-arial11", false]] as const) {
    it(`retains supplied footer single strikethrough (strike=${strike}, ${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
      await inspect(await convert(input, route), [["FOOTER marker", strike]]);
    });
  }
  for (const reset of ['style:text-line-through-style="none"', 'style:text-line-through-type="none"']) {
    it(`restores nested strike and honors ${reset} in the footer (${route})`, async () => {
      const styles = `<style:style style:name="Strike" style:family="paragraph"><style:text-properties style:text-line-through-style="solid" style:text-line-through-type="single"/></style:style>
        <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Strike"/>
        <style:style style:name="Off" style:family="text"><style:text-properties ${reset}/></style:style>
        <style:style style:name="On" style:family="text"><style:text-properties style:text-line-through-style="solid" style:text-line-through-type="single"/></style:style>`;
      const input = document('<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="On">é&amp;C</text:span>D</text:span>E</text:p><text:p>Plain</text:p>', styles);
      await inspect(await convert(input, route), [["A", true], ["B", false], ["é&C", true], ["D", false], ["E", true], ["Plain", false]]);
    });
  }
}
