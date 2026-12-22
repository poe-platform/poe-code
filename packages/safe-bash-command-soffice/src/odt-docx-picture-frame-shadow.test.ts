import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-docx-picture-frame-shadow/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.localName, attribute.value]));
const describe = (node: XmlElement): unknown => ({tag: node.localName, attrs: attributes(node), children: node.children.map(describe)});

// Recorded saved-DOCX expectations: Writer frame shadows average the two offsets,
// reserve space inside the flow box, and quantize alpha through an eight-bit color.
for (const expected of reference.cases) it(`retains editable frame shadow and occupied space (${expected.file})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-frame-shadow/${expected.file}`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const original = input.slice(), backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    for (const name of ["extent", "effectExtent", "ext", "effectLst"] as const) {
      const found = nodes.filter(node => node.localName === name);
      if (name === "effectExtent" && !found.length && Object.values(expected[name]!).every(value => value === "0")) continue;
      assert.equal(found.length, expected[name] ? 1 : 0, name);
      assert.deepEqual(found[0] ? name === "effectLst" ? describe(found[0]) : attributes(found[0]) : null, expected[name], name);
      if (name === "effectLst") for (const effect of found) for (const node of elements(effect)) assert.equal(node.namespace, "http://schemas.openxmlformats.org/drawingml/2006/main");
    }
    const extent = expected.extent!, effects = expected.effectExtent!;
    assert.equal(Number(extent.cx) + Number(effects.l) + Number(effects.r), 914400);
    assert.equal(Number(extent.cy) + Number(effects.t) + Number(effects.b), 457200);
    const inline = nodes.find(node => node.localName === "inline")!;
    for (const side of ["T", "B", "L", "R"]) assert.equal(attributes(inline)[`dist${side}`], "0");
    assert.equal(nodes.filter(node => node.localName === "t" || node.localName === "drawing").map(node => node.localName === "drawing" ? "[picture]" : node.text).join(""), "Alpha [picture] GammaBody marker");
    const sourceImages = [...readZipArchiveEntries(input)].filter(([name]) => name.startsWith("Pictures/"));
    const images = [...parts].filter(([name]) => name.startsWith("word/media/"));
    assert.equal(sourceImages.length, 1);
    assert.equal(images.length, 1);
    assert.deepEqual(images[0]![1], sourceImages[0]![1]);
  } finally {await backing.destroy();}
});

// These namespace controls are Writer frames; Draw pictures have no parent style.
for (const [name, shadow] of [
  ["Draw shadow alone", 'draw:shadow="visible" draw:shadow-offset-x="3pt" draw:shadow-offset-y="3pt"'],
  ["Draw shadow before Writer frame shadow", 'draw:shadow="visible" style:shadow="#303030 3pt 3pt"'],
  ["Writer frame shadow before Draw shadow", 'style:shadow="#303030 3pt 3pt" draw:shadow="hidden"']
] as const) it(`distinguishes ${name}`, async () => {
  const seed = await readFile(new URL("./fixtures/odt-docx-picture-frame-shadow/odt-picture-frame-shadow-png-baseline.odt", import.meta.url));
  const image = [...readZipArchiveEntries(seed)].find(([path]) => path.startsWith("Pictures/"))![1];
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:automatic-styles><style:style style:name="Picture" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties ${shadow}/></style:style></office:automatic-styles><office:body><office:text><text:p><draw:frame draw:style-name="Picture" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="Pictures/picture.png"/></draw:frame></text:p></office:text></office:body></office:document-content>`),
    "Pictures/picture.png": image
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.docx")!);
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
  const effect = nodes.find(node => node.localName === "outerShdw");
  assert.deepEqual(effect && attributes(effect), name === "Draw shadow alone" ? undefined : {dist: "53340", dir: "2700000"});
});
