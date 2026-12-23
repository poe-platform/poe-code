import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfOdtFonts} from "./rtf-odt-fonts.js";
import recorded from "./fixtures/rtf-odt-sections.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  const text = (node: XmlElement): string => node.name === "text:line-break" ? "\n"
    : node.name === "text:s" ? " ".repeat(Number(node.attributes.find(a => a.name === "text:c")?.value ?? 1))
    : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  return {paragraphs: nodes.filter(node => node.name === "text:p").map(text), sections: nodes.filter(node => node.name === "text:section")};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const sample of recorded.cases) it(`exports recorded RTF paragraph flow without invented sections: ${sample.name}`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!);
  assert.deepEqual(actual.paragraphs, sample.paragraphs);
  assert.equal(actual.sections.length, sample.sections);
  assert.deepEqual(files.get("/input.rtf"), original);
});

for (const route of ["file", "command"] as const) it(`retains ordinary paragraphs through ${route} ODT conversion`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "three")!, input = encode(sample.rtf);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(await readFuseFile(fs, "/output/input.odt"));
    assert.deepEqual(actual.paragraphs, sample.paragraphs);
    assert.equal(actual.sections.length, sample.sections);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.rtf", "output"]);
  } finally {await fs.destroy();}
});

it("preserves authored sections while removing their paragraph metadata wrappers", async () => {
  const html = encode('<div id="authored"><p data-rtf-alignment="right">Alpha</p><div class="source-section"><p data-rtf-alignment="left">Beta</p></div></div><p data-rtf-alignment="left">Gamma</p>');
  const actual = inspect(await rtfOdtFonts(html, new AbortController().signal, []));
  assert.deepEqual(actual.paragraphs, ["Alpha", "Beta", "Gamma"]);
  assert.equal(actual.sections.length, 2);
  assert.equal(actual.sections[0]!.attributes.find(a => a.name === "text:name")?.value, "authored");
  assert.deepEqual(actual.sections[0]!.children.map(node => node.name), ["text:p", "text:section"]);
  assert.deepEqual(actual.sections[1]!.children.map(node => node.name), ["text:p"]);
});
