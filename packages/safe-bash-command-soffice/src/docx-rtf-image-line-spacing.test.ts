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
const baseStyle = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:line="1200" w:lineRule="exact"/></w:pPr></w:style>';

// Recorded LibreOffice WASM 24.8.8 reference: exact 60pt moves the image
// and following text; automatic 200% reserves more text-line space without
// resizing the picture. RTF uses signed twips and 240ths of a line respectively.
for (const route of ["command", "file"] as const) it(`preserves editable inline-image paragraph line spacing (${route})`, async () => {
  for (const [name, properties, styles, line, multiple, family = "Cambria", size = 22] of [
    ["exact60", '<w:spacing w:line="1200" w:lineRule="exact"/>', "", -1200, 0],
    ["auto200", '<w:spacing w:line="480" w:lineRule="auto"/>', "", 480, 1],
    ["minimum", '<w:spacing w:line="1200" w:lineRule="atLeast"/>', "", 1200, 0],
    ["inherited", '<w:pStyle w:val="Child"/>', baseStyle + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>', -1200, 0],
    ["single reset", '<w:pStyle w:val="Base"/><w:spacing w:line="240" w:lineRule="auto"/>', baseStyle, 240, 1],
    ["rule reset", '<w:pStyle w:val="Base"/><w:spacing w:lineRule="auto"/>', baseStyle, 240, 1],
    ["document defaults", "", '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>', 480, 1],
    ["inherited font", '<w:pStyle w:val="Base"/>', baseStyle.replace("</w:style>", '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/></w:rPr></w:style>'), -1200, 0, "Courier New", 28],
    ["absent", "", "", undefined, undefined],
  ] as const) {
    const imageProperties = properties.includes("<w:spacing ") ? properties.replace("<w:spacing ", '<w:spacing w:before="0" w:after="0" ') : properties + '<w:spacing w:before="0" w:after="0"/>';
    const sourceParts = new Map(parts);
    const paragraphs = decode(parts.get("word/document.xml")!).split("<w:p>");
    sourceParts.set("word/document.xml", encode(paragraphs.map((paragraph, index) => index === 0 ? paragraph
      : `<w:p><w:pPr>${index === 2 ? imageProperties : '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>'}</w:pPr>${paragraph}`).join("")));
    const fontDefaults = '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>';
    const styleXml = styles.includes("</w:docDefaults>") ? styles.replace("</w:docDefaults>", fontDefaults + "</w:docDefaults>") : `<w:docDefaults>${fontDefaults}</w:docDefaults>${styles}`;
    sourceParts.set("word/styles.xml", encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styleXml}</w:styles>`));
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
      for (const [control, value] of [["sl", line], ["slmult", multiple]] as const) {
        assert.deepEqual(controls.filter(token => token.startsWith(control) && !token.slice(control.length).startsWith("mult")), value === undefined ? [] : [control + value], `${name}: ${control}`);
        for (const index of [0, 2]) assert.ok(body[index]!.includes(`\\${control}${control === "sl" ? 240 : 1}`), `${name}: adjacent spacing unchanged`);
      }
      for (const paragraph of body) {
        assert.ok(paragraph.includes("\\sb0"));
        assert.ok(paragraph.includes("\\sa0"));
      }
      assert.ok(rtf.includes(`${family};`), "retain paragraph font for automatic line reservation");
      assert.ok(controls.includes("s2"), "select the picture paragraph style");
      assert.ok(rtf.includes(`\\fs${size} Paragraph2;`), "style retains paragraph font size rather than picture run size");
      assert.equal(rtf.split("\\pict").length, 2);
      assert.ok(!rtf.includes("\\pos"), `${name}: picture remains inline`);
      const picture = body[1]!.indexOf("{\\pict\\pngblip\\picw40\\pich40\\picwgoal720\\pichgoal720 ");
      assert.ok(picture >= 0, `${name}: image dimensions unchanged`);
      assert.deepEqual(new Uint8Array(Buffer.from(body[1]!.slice(body[1]!.indexOf(" ", picture) + 1, body[1]!.indexOf("}", picture)), "hex")), media);

    } finally {await fs.destroy();}
  }
});
