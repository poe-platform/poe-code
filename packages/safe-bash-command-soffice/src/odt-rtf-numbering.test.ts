import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const rule = (level = 1, start = 1) => `<text:list-level-style-number text:level="${level}" style:num-format="1" style:num-suffix="." text:start-value="${start}"><style:list-level-properties><style:list-level-label-alignment fo:margin-left="${level * 18}pt" fo:text-indent="-18pt" text:list-tab-stop-position="${level * 18}pt" text:label-followed-by="listtab"/></style:list-level-properties></text:list-level-style-number>`;
const item = (text: string, start?: number) => `<text:list-item${start === undefined ? "" : ` text:start-value="${start}"`}><text:p>${text}</text:p></text:list-item>`;
const list = (items: string) => `<text:list text:style-name="Decimal">${items}</text:list>`;
function document(body: string, rules = rule(), named = false) {
  const styles = `<text:list-style style:name="Decimal">${rules}</text:list-style>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${named ? "" : styles}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    ...(named ? {"styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)} : {})
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await readFuseFile(fs, "/input.rtf");
    let visible = "";
    for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) visible += new TextDecoder().decode(bytes);
    const rtf = new TextDecoder().decode(output);
    return {rtf, visible, paragraphs: rtf.split("{\\pard").slice(1)};
  } finally { await fs.destroy(); }
}
{
  it(`preserves numbering-label sizes independently of body text (command)`, async () => {
    const bodies = [];
    // LibreOffice WASM 24.8.8 (converter 2.7.2) reopens these labels at
    // 24pt/11pt, with both bodies at 11pt and editable decimal numbering.
    for (const size of [24, 11]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-number-label-arial${size}.odt`, import.meta.url)));
      const {rtf, paragraphs, visible} = await convert(input, "command");
      const definition = rtf.slice(rtf.indexOf("{\\listlevel"), rtf.indexOf("\\listid1"));
      assert.ok(definition.includes(`\\fs${size * 2}`), definition);
      assert.ok(definition.includes("\\f5"), definition);
      assert.ok(rtf.includes("{\\f5 Arial;}"), rtf);
      assert.ok(definition.includes("\\levelnfc0\\leveljc0\\levelstartat1"));
      assert.ok(visible.includes("1.\tAlpha item"), visible);
      assert.ok(visible.includes("2.\tBeta item"), visible);
      for (const paragraph of paragraphs) {
        assert.ok(paragraph.includes("\\ls1\\ilvl0"));
        assert.ok(paragraph.includes(`{\\listtext\\f5\\fs${size * 2} `), paragraph);
        const body = paragraph.slice(paragraph.indexOf("}") + 1);
        assert.ok(body.includes("\\fs22\\"), body);
        // Empty formatting runs may retain the label size; compare only painted characters.
        const characters: [number, number][] = [], sizes: number[] = [];
        let fontSize = 24;
        for await (const token of tokenizeRtf(toByteSource("{\\rtf1 " + body.slice(0, body.indexOf("\\par}")) + "}"), {signal: new AbortController().signal})) {
          if (token.kind === "open") sizes.push(fontSize);
          else if (token.kind === "close") fontSize = sizes.pop() ?? 24;
          else if (token.kind === "control" && token.name === "fs") fontSize = token.parameter!;
          else if (token.kind === "byte" && token.byte >= 32) characters.push([token.byte, fontSize]);
        }
        assert.ok(characters.length);
        assert.ok(characters.every(([, size]) => size === 22));
        bodies.push(characters);
      }
    }
    assert.deepEqual(bodies.slice(0, 2), bodies.slice(2));
  });
  it(`exports the supplied ODT list as semantic RTF numbering (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-numbered-list.odt", import.meta.url)));
    const {rtf, paragraphs, visible} = await convert(input, "command");
    assert.ok(rtf.includes("{\\*\\listtable"), rtf);
    assert.ok(rtf.includes("\\levelnfc0"));
    assert.ok(rtf.includes("\\levelstartat1"));
    assert.ok(rtf.includes("{\\leveltext \\'02\\'00.;}"));
    assert.ok(rtf.includes("{\\levelnumbers\\'01;}"));
    assert.ok(rtf.includes("{\\listoverride\\listid1\\listoverridecount0\\ls1}"));
    assert.equal(paragraphs.length, 2);
    for (const paragraph of paragraphs) {
      assert.ok(paragraph.includes("\\ls1\\ilvl0"));
      assert.ok(paragraph.includes("\\li360\\fi-360\\tx360"));
      assert.equal(paragraph.split("\\listtext").length, 2);
    }
    assert.ok(visible.includes("1.\tAlpha item"), visible);
    assert.ok(visible.includes("2.\tBeta item"), visible);
  });
  for (const named of [false, true]) it(`preserves separate starts, restarts, and ordinary paragraphs (command, named=${named})`, async () => {
    const {rtf, paragraphs} = await convert(document(list('<text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>Five</text:p><text:p>Continuation</text:p></text:list-item>' + item("Six") + item("Nine", 9) + item("Ten")) + list(item("Zero", 0) + item("One")) + '<text:p>After</text:p>', rule(1, 5), named), "command");
    for (const start of [5, 9, 0]) assert.ok(rtf.includes(`\\levelstartat${start}`));
    assert.equal(paragraphs.length, 9);
    for (const index of [0, 2, 8]) assert.ok(!paragraphs[index]!.includes("\\ls"), paragraphs[index]);
    for (const [indices, id] of [[[1, 3], 1], [[4, 5], 2], [[6, 7], 3]] as const) {
      assert.ok(rtf.includes(`{\\listoverride\\listid${id}\\listoverridecount0\\ls${id}}`));
      for (const index of indices) assert.ok(paragraphs[index]!.includes(`\\ls${id}\\ilvl0`));
    }
  });
  it(`retains nested decimal levels and resumes their parent (command)`, async () => {
    const {paragraphs, rtf} = await convert(document(list('<text:list-item><text:p>Parent</text:p>' + list(item("Nested")) + '</text:list-item>' + item("Next parent")), rule() + rule(2, 7)), "command");
    assert.ok(paragraphs[0]!.includes("\\ls1\\ilvl0"));
    assert.ok(paragraphs[1]!.includes("\\ls2\\ilvl1"));
    assert.ok(paragraphs[1]!.includes("\\li720\\fi-360\\tx720"));
    assert.ok(paragraphs[2]!.includes("\\ls1\\ilvl0"));
    assert.ok(rtf.includes("{\\leveltext \\'02\\'01.;}"));
    assert.ok(rtf.includes("\\levelstartat7"));
  });
  it(`keeps decimal instances and bullet definitions distinct (command)`, async () => {
    const bullet = '<text:list-level-style-bullet text:level="2" text:bullet-char="•"/>';
    const body = list('<text:list-item><text:p>Parent</text:p>' + list(item("Bullet")) + '</text:list-item>' + item("Next")) + list(item("Restart"));
    const {rtf, paragraphs} = await convert(document(body, rule() + bullet), "command");
    assert.ok(rtf.includes("\\levelnfc23"));
    assert.ok(rtf.includes("\\levelnfc0"));
    for (const [index, id] of [[0, 1], [1, 2], [2, 1], [3, 3]])
      assert.ok(paragraphs[index!]!.includes(`\\ls${id}\\ilvl0`));
    for (const id of [1, 2, 3]) assert.ok(rtf.includes(`{\\listoverride\\listid${id}\\listoverridecount0\\ls${id}}`));
  });
  it(`escapes Unicode and RTF syntax in decimal labels (command)`, async () => {
    const rules = rule().replace('style:num-suffix="."', 'style:num-prefix="é{\\" style:num-suffix="}"');
    const {rtf, visible} = await convert(document(list(item("Item")), rules), "command");
    assert.ok(rtf.includes("{\\leveltext \\'05\\u233?\\{\\\\\\'00\\};}"), rtf);
    assert.ok(rtf.includes("{\\levelnumbers\\'04;}"));
    assert.ok(visible.includes("é{\\1}\tItem"), visible);
  });
}
for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and previous RTF on numbered-list ${mode}`, async () => {
  const input = document(list(item("First") + item("Second"))), previous = encode("previous RTF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
  } finally { await fs.destroy(); }
});
