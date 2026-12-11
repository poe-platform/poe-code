import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
for (const route of ["command", "file"] as const) for (const [name, width, height, orientation] of [
  ["supplied 5x7", 360, 504, undefined],
  ["Letter", 612, 792, "portrait"],
  ["landscape", 792, 612, "landscape"]
] as const) it(`preserves selected ODT page geometry in RTF (${name}, ${route})`, async () => {
  const input = name === "supplied 5x7" ? new Uint8Array(await readFile(new URL("./fixtures/odt-page-size.odt", import.meta.url))) : createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Selected"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Child">Page geometry</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Selected" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles><style:page-layout style:name="Unused"><style:page-layout-properties fo:page-width="4in" fo:page-height="4in"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="${width}pt" fo:page-height="${height}pt" style:print-orientation="${orientation}" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Unused" style:page-layout-name="Unused"/><style:master-page style:name="Selected" style:page-layout-name="Layout"/></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const rtf = new TextDecoder().decode(await readFuseFile(fs, "/output/input.rtf"));
    assert.ok(rtf.includes(`\\sectd\\pgwsxn${width * 20}\\pghsxn${height * 20}`), rtf);
    assert.equal(rtf.includes("\\lndscpsxn"), orientation === "landscape", rtf);
    assert.ok(rtf.indexOf("\\sectd") < rtf.indexOf("\\pard"), rtf);
  } finally { await fs.destroy(); }
});
