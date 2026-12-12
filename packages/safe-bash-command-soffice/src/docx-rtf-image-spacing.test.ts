import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-rtf-inline-image.docx", import.meta.url))));
const media = [...parts].find(([name]) => name.startsWith("word/media/"))![1];
const baseStyle = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:before="360" w:after="120"/></w:pPr></w:style>';

// LibreOffice WASM 2.7.2 / Writer 24.8.8 recorded deltas: 18pt before moves
// the image and After by 18pt; 18pt after moves only After. Before stays put.
// Preserve the source 36pt image extent; Writer's 35.95pt rounding is separate.
for (const route of ["command", "file"] as const) it(`preserves editable inline-image paragraph spacing (${route})`, async () => {
  for (const [name, properties, styles, before, after] of [
    ["zero", '<w:spacing w:before="0" w:after="0"/>', "", 0, 0],
    ["before18", '<w:spacing w:before="360" w:after="0"/>', "", 360, 0],
    ["after18", '<w:spacing w:before="0" w:after="360"/>', "", 0, 360],
    ["both", '<w:spacing w:before="123" w:after="360"/>', "", 123, 360],
    ["inherited", '<w:pStyle w:val="Child"/>', baseStyle + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>', 360, 120],
    ["zero reset", '<w:pStyle w:val="Base"/><w:spacing w:before="0" w:after="0"/>', baseStyle, 0, 0],
    ["partial override", '<w:pStyle w:val="Base"/><w:spacing w:before="0"/>', baseStyle, 0, 120],
    ["document defaults", "", '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:before="120" w:after="240"/></w:pPr></w:pPrDefault></w:docDefaults>', 120, 240],
    ["absent", "", "", undefined, undefined],
  ] as const) {
    const sourceParts = new Map(parts);
    const paragraphs = decode(parts.get("word/document.xml")!).split("<w:p>");
    sourceParts.set("word/document.xml", encode(paragraphs.map((paragraph, index) => index === 0 ? paragraph
      : `<w:p><w:pPr>${index === 2 ? properties : '<w:spacing w:before="0" w:after="0"/>'}</w:pPr>${paragraph}`).join("")));
    sourceParts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`));
    const source = createStoredZipArchive(Object.fromEntries(sourceParts)), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", source);
      const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0, name);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
      const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
      const body = rtf.split("\\pard").slice(1);
      assert.equal(body.length, 3, `${name}: no artificial blank paragraphs`);
      assert.ok(body[0]!.includes("Before"));
      assert.ok(body[2]!.includes("After"));
      const controls = body[1]!.split(" ")[0]!.split("\\");
      for (const [control, value] of [["sb", before], ["sa", after]] as const) {
        assert.deepEqual(controls.filter(token => token.startsWith(control)), value === undefined ? [] : [control + value], `${name}: ${control}`);
        for (const index of [0, 2]) assert.ok(body[index]!.includes(`\\${control}0`), `${name}: adjacent spacing unchanged`);
      }
      assert.equal(rtf.split("\\pict").length, 2);
      assert.ok(!rtf.includes("\\pos"), `${name}: picture remains inline`);
      const picture = body[1]!.indexOf("{\\pict\\pngblip\\picw40\\pich40\\picwgoal720\\pichgoal720 ");
      assert.ok(picture >= 0, `${name}: image dimensions unchanged`);
      assert.deepEqual(new Uint8Array(Buffer.from(body[1]!.slice(body[1]!.indexOf(" ", picture) + 1, body[1]!.indexOf("}", picture)), "hex")), media);

    } finally {await fs.destroy();}
  }
});
