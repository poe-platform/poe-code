import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-docx-picture-shadow-blur/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

for (const expected of reference.cases) it(`retains drawing-picture shadow blur through DOCX (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-shadow-blur/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    const output = await readFuseFile(backing, "/output/input.docx"), parts = readZipArchiveEntries(output);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const shadow = nodes.find(node => node.localName === "outerShdw");
    assert.ok(shadow, "editable picture shadow");
    for (const [name, value] of Object.entries(expected.shadow)) assert.equal(attribute(shadow, name), value, name);
    assert.equal(attribute(shadow.children[0], "val")?.toLowerCase(), expected.color);
    assert.equal(attribute(shadow.children[0]?.children[0], "val"), expected.alpha);
    for (const name of ["extent", "ext"]) {
      const extent = nodes.find(node => node.localName === name);
      assert.equal(attribute(extent, "cx"), "914400");
      assert.equal(attribute(extent, "cy"), "457200");
    }
    const effectExtent = nodes.find(node => node.localName === "effectExtent");
    for (const edge of ["l", "t", "r", "b"]) assert.equal(attribute(effectExtent, edge) ?? "0", "0");
    assert.deepEqual(nodes.filter(node => node.localName === "t").map(node => node.text), ["Alpha ", " ", "Gamma", "Body marker"]);
    const sourceMedia = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    const outputMedia = [...parts].filter(([name]) => name.startsWith("word/media/"));
    assert.equal(sourceMedia.length, 1); assert.equal(outputMedia.length, 1);
    assert.deepEqual(outputMedia[0]![1], sourceMedia[0]![1]);

    const files = new Map([["/saved.docx", output]]);
    const reopened = await runSofficeCli(["--headless", "--convert-to", "odt", "/saved.docx"], files);
    assert.equal(reopened.exitCode, 0, reopened.stderr);
    const content = readZipArchiveEntries(files.get("/saved.odt")!).get("content.xml");
    const properties = [...elements(parseXml(new TextDecoder().decode(content)))].find(node => node.localName === "graphic-properties" && attribute(node, "shadow") === "visible");
    assert.equal(attribute(properties, "shadow-blur"), expected.reopenedBlur);
    assert.equal(attribute(properties, "shadow-opacity"), "50%");
    assert.equal(attribute(properties, "shadow-color"), `#${expected.color}`);
  } finally {await fs.destroy();}
});

it("retains explicit zero blur and equivalent physical blur units", async () => {
  const source = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-shadow-blur/png-blur2.odt", import.meta.url))));
  const media = [...source].find(([name]) => name.startsWith("Pictures/"))![1];
  const radii = ["0pt", "0.71mm", "0.141cm"];
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:loext="loext"><office:automatic-styles>${radii.map((radius, i) => `<style:style style:name="Picture${i}" style:family="graphic"><style:graphic-properties style:run-through="foreground" draw:shadow="visible" draw:shadow-offset-x="3pt" draw:shadow-offset-y="6pt" draw:shadow-color="#c02040" draw:shadow-opacity="50%" loext:shadow-blur="${radius}"/></style:style>`).join("")}</office:automatic-styles><office:body><office:text>${radii.map((_, i) => `<text:p><draw:frame draw:style-name="Picture${i}" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame></text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "picture.png": media
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const document = readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml");
  const shadows = [...elements(parseXml(new TextDecoder().decode(document)))].filter(node => node.localName === "outerShdw");
  assert.deepEqual(shadows.map(node => attribute(node, "blurRad")), ["0", "25560", "50760"]);
});

it("rejects invalid blur radii without replacing the saved document", async () => {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-shadow-blur/png-blur2.odt", import.meta.url))));
  const content = new TextDecoder().decode(parts.get("content.xml"));
  assert.ok(content.includes('loext:shadow-blur="2pt"'));
  for (const radius of ["-0.001pt", "9999999999pt", "NaNpt"]) {
    parts.set("content.xml", new TextEncoder().encode(content.replace('loext:shadow-blur="2pt"', `loext:shadow-blur="${radius}"`)));
    const input = createStoredZipArchive(Object.fromEntries(parts)), saved = new TextEncoder().encode("previous document");
    const files = new Map([["/input.odt", input], ["/input.docx", saved]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(result.exitCode, 1, radius);
    assert.ok(result.stderr.includes("Invalid ODT"), result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual(files.get("/input.docx"), saved);
  }
});
