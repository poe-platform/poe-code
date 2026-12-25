import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-docx-picture-contours/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-contours/inputs.zip", import.meta.url))));

for (const expected of reference.cases) it(`retains authored picture contour geometry and mode (${expected.file})`, async () => {
  const input = inputs.get(expected.file)!;
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const parts = readZipArchiveEntries(await readFuseFile(backing, "/output/input.docx"));
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.equal(nodes.filter(node => node.localName === "anchor").length, 1);
    assert.deepEqual(nodes.filter(node => node.localName === "posOffset").map(node => node.text), expected.position);
    for (const extent of ["extent", "ext"])
      for (const [name, value] of Object.entries(expected.extent)) assert.equal(attribute(nodes.find(node => node.localName === extent), name), value);
    const polygon = nodes.find(node => node.localName === "wrapPolygon");
    assert.equal(attribute(polygon, "edited"), expected.edited ?? undefined);
    assert.deepEqual(polygon?.children.map(node => ({x: attribute(node, "x"), y: attribute(node, "y")})) ?? [], expected.points);
    if (polygon) assert.deepEqual(polygon.children.map(node => node.localName), expected.points.map((_, i) => i ? "lineTo" : "start"));
    const wrap = nodes.filter(node => node.localName.startsWith("wrap") && node.localName !== "wrapPolygon");
    assert.deepEqual(wrap.map(node => node.localName), [expected.wrap]);
    assert.equal(attribute(wrap[0], "wrapText"), expected.wrapText ?? undefined);
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), expected.text);
    const sourceImage = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
    const relationships = parseXml(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")));
    const image = relationships.children.find(node => attribute(node, "Id") === attribute(nodes.find(node => node.localName === "blip"), "embed"));
    assert.deepEqual(parts.get(`word/${attribute(image, "Target")}`), sourceImage);
  } finally { await backing.destroy(); }
});

it("resolves default, inherited and overridden full contour modes through the SDK", async () => {
  const input = inputs.get("odt-picture-contours-png-notch-outside.odt")!;
  const image = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  const encode = (value: string) => new TextEncoder().encode(value);
  for (const [defaults, parent, own, expected] of [
    ["full", "", "", "wrapThrough"],
    ["outside", "full", "", "wrapThrough"],
    ["full", "outside", "", "wrapTight"],
    ["outside", "full", "outside", "wrapTight"],
    ["full", "outside", "full", "wrapThrough"]
  ]) {
    const source = createStoredZipArchive({
      "styles.xml": encode(`<office ${ns}><office:styles><style:default-style style:family="graphic"><style:graphic-properties style:wrap="parallel" style:wrap-contour="true" style:wrap-contour-mode="${defaults}"/></style:default-style><style:style style:name="Base" style:family="graphic"><style:graphic-properties${parent ? ` style:wrap-contour-mode="${parent}"` : ""}/></style:style></office:styles></office>`),
      "content.xml": encode(`<office ${ns}><office:automatic-styles><style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties${own ? ` style:wrap-contour-mode="${own}"` : ""}/></style:style></office:automatic-styles><office:body><office:text><text:p>Before<draw:frame draw:style-name="Picture" text:anchor-type="page" svg:width="144pt" svg:height="108pt" svg:x="216pt" svg:y="48pt"><draw:image xlink:href="image.png"/><draw:contour-polygon svg:width="24px" svg:height="12px" svg:viewBox="0 0 2400 1200" draw:points="0,0 2400,0 2400,1200 2000,1200 2000,400 400,400 400,1200 0,1200 0,0"/></draw:frame>After</text:p></office:text></office:body></office>`),
      "image.png": image
    });
    const files = new Map([["/input.odt", source]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), source);
    const parts = readZipArchiveEntries(files.get("/input.docx")!);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    assert.equal(nodes.find(node => node.localName.startsWith("wrap"))?.localName, expected, `${defaults}/${parent}/${own}`);
    const polygon = nodes.find(node => node.localName === "wrapPolygon");
    assert.deepEqual(polygon?.children.map(node => ({x: attribute(node, "x"), y: attribute(node, "y")})), reference.cases.find(item => item.file === "odt-picture-contours-png-notch-outside.odt")!.points);
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "BeforeAfter");
  }
});

it("resolves inherited and disabled contours through the SDK and bounds invalid geometry", async () => {
  const input = inputs.get("odt-picture-contours-png-triangle-outside.odt")!;
  const image = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"';
  for (const [name, defaults, parent, own, anchor, geometry, expected] of [
    ["default", "true", "", "", "page", 'draw:points="0,0 2400,0 0,1200"', "wrapTight"],
    ["parent", "false", "true", "", "paragraph", 'svg:d="m0 0 2.4e3 0 -2400 1200z"', "wrapTight"],
    ["override", "true", "true", "false", "page", 'svg:d="invalid"', "wrapSquare"],
    ["inline", "true", "", "", "as-char", 'draw:points="0,0 2400,0 0,1200"', ""],
    ["automatic", "true", "", "", "page", 'draw:recreate-on-edit="true" svg:d="invalid"', "wrapTight"],
    ["nonfinite", "true", "", "", "page", 'svg:d="M0 0 L1e999 0 L0 1200Z"', "error"],
    ["too many points", "true", "", "", "page", `draw:points="${"0,0 ".repeat(513)}"`, "error"]
  ]) {
    const encode = (value: string) => new TextEncoder().encode(value);
    const source = createStoredZipArchive({
      "styles.xml": encode(`<office ${ns}><office:styles><style:default-style style:family="graphic"><style:graphic-properties style:wrap="parallel" style:wrap-contour="${defaults}"/></style:default-style><style:style style:name="Base" style:family="graphic"><style:graphic-properties${parent ? ` style:wrap-contour="${parent}"` : ""}/></style:style></office:styles></office>`),
      "content.xml": encode(`<office ${ns}><office:automatic-styles><style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties${own ? ` style:wrap-contour="${own}"` : ""}/></style:style></office:automatic-styles><office:body><office:text><text:p>Before<draw:frame draw:style-name="Picture" text:anchor-type="${anchor}" svg:width="144pt" svg:height="108pt" svg:x="216pt" svg:y="48pt"><draw:image xlink:href="image.png"/><draw:contour-${geometry!.includes("draw:points") ? "polygon" : "path"} svg:width="24px" svg:height="12px" svg:viewBox="0 0 2400 1200" ${geometry}/></draw:frame>After</text:p></office:text></office:body></office>`),
      "image.png": image
    });
    const files = new Map([["/input.odt", source]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.deepEqual(files.get("/input.odt"), source, name);
    if (expected === "error") {
      assert.equal(result.exitCode, 1, name);
      assert.ok(result.stderr.includes("contour"), result.stderr);
      assert.equal(files.has("/input.docx"), false, name);
      continue;
    }
    assert.equal(result.exitCode, 0, result.stderr);
    const parts = readZipArchiveEntries(files.get("/input.docx")!);
    const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get("word/document.xml"))))];
    const wrap = nodes.find(node => node.localName.startsWith("wrap"));
    assert.equal(wrap?.localName ?? "", expected, name);
    assert.equal(attribute(nodes.find(node => node.localName === "extent"), "cx"), "1828800", name);
    assert.equal(nodes.filter(node => node.localName === "t").map(node => node.text).join(""), "BeforeAfter", name);
  }
});
