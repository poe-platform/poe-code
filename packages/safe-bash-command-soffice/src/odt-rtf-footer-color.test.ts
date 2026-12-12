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
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p text:style-name="Black">BODY marker</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}<style:style style:name="Black" style:family="paragraph"><style:text-properties fo:color="#000000"/></style:style></office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>${footer}</style:footer></style:master-page></office:master-styles></office:document-styles>`)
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
async function inspect(bytes: Uint8Array, footer: [string, number][]) {
  let body = "";
  for await (const chunk of renderRtf(toByteSource(bytes), {format: "text", signal: new AbortController().signal})) body += new TextDecoder().decode(chunk);
  assert.equal(body.trim(), "BODY marker", "footer remains a separate story");
  assert.equal(new TextDecoder().decode(bytes).split("{\\footer").length, 2);
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const actual: [string, number][] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") for (const char of event.value) if (char.trim()) actual.push([char, event.color]);
    step = parser.next(value);
  }
  assert.deepEqual(actual, [...footer, ["BODY marker", 0] as [string, number]].flatMap(([text, color]) => [...text].filter(char => char.trim()).map(char => [char, color])));
  for (const [, color] of footer) if (color) assert.ok([...colors.values()].includes(color), "footer color is in the editable RTF palette");
}
for (const route of ["command", "file"] as const) {
  // LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) retains FF0000.
  for (const [name, color] of [["red", 0xff0000], ["arial12", 0]] as const) it(`retains the supplied ${name} footer color in RTF (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-color/odt-footer-${name}.odt`, import.meta.url)));
    await inspect(await convert(input, route), [["FOOTER marker", color]]);
  });
  it(`restores inherited, nested, explicit black and default footer colors (${route})`, async () => {
    const styles = '<style:style style:name="Red" style:family="paragraph"><style:text-properties fo:color="#ff0000"/></style:style><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Red"/><style:style style:name="Black" style:family="text"><style:text-properties fo:color="#000000"/></style:style><style:style style:name="Green" style:family="text"><style:text-properties fo:color="#12ab34"/></style:style>';
    const input = document('<text:p text:style-name="Child">Red<text:span text:style-name="Black">Black<text:span text:style-name="Green">é&amp;Green</text:span>Black</text:span>Red</text:p><text:p>Default</text:p>', styles);
    await inspect(await convert(input, route), [["Red", 0xff0000], ["Black", 0], ["é&Green", 0x12ab34], ["Black", 0], ["Red", 0xff0000], ["Default", 0]]);
  });
  it(`keeps default footer color around an explicit black paragraph (${route})`, async () => {
    const input = document('<text:p>Red</text:p><text:p text:style-name="Black">Black</text:p><text:p>Red</text:p>', '<style:default-style style:family="paragraph"><style:text-properties fo:color="#FF0000"/></style:default-style>');
    await inspect(await convert(input, route), [["Red", 0xff0000], ["Black", 0], ["Red", 0xff0000]]);
  });
}
