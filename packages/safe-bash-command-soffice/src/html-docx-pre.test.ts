import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import cases from "./html-docx-pre-cases.json" with {type: "json"};

// Recorded DOCX paragraphs and scoped bold/italic from @matbee/libreoffice-converter
// 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// PRE source lines are paragraphs, including empty lines; ordinary P/BR is
// covered separately in html-docx-breaks.test.ts. No reference runtime is needed.
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

for (const sample of cases) test(`HTML PRE DOCX matches recorded Writer paragraphs: ${sample.name}`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    for (const [source, target] of [["/input.html", "docx"], ["/output/input.docx", "txt"]] as const) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", source]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
    }
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    const root = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
    const nodes = [...elements(root)];
    assert.equal(nodes.filter(node => node.name === "w:br").length, 0);
    assert.deepEqual(nodes.filter(node => node.name === "w:p").map(paragraph =>
      [...elements(paragraph)].filter(node => node.name === "w:r").flatMap(run => {
        const text = run.children.filter(node => node.name === "w:t").map(node => node.text ?? "").join("");
        assert.ok(!text.includes("\n"), "source newlines must be paragraph boundaries");
        const props = run.children.find(node => node.name === "w:rPr")?.children ?? [];
        return [...text].map(text => ({text, bold: props.some(node => node.name === "w:b"), italic: props.some(node => node.name === "w:i")}));
      })), sample.paragraphs.map(paragraph => paragraph.flatMap(run => [...run.text].map(text => ({...run, text})))));
    const expected = sample.paragraphs.map(paragraph => paragraph.map(run => run.text).join("")).join("\n") + "\n";
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output/input.txt")), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});
