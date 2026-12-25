import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;

it("rounds physical soft-edge units through hundredths of a millimeter", async () => {
  const source = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-glow/odt-picture-draw-effects-png-soft2.odt", import.meta.url))));
  const media = [...source].find(([name]) => name.startsWith("Pictures/"))![1];
  const radii = ["0.001pt", "0.71mm", "0.141cm"];
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:loext="loext"><office:automatic-styles>${radii.map((radius, i) => `<style:style style:name="Picture${i}" style:family="graphic"><style:graphic-properties style:run-through="foreground" loext:softedge-radius="${radius}"/></style:style>`).join("")}</office:automatic-styles><office:body><office:text>${radii.map((_, i) => `<text:p><draw:frame draw:style-name="Picture${i}" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame></text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "picture.png": media
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const document = readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml");
  const pictures = [...elements(parseXml(new TextDecoder().decode(document)))].filter(node => node.localName === "spPr");
  assert.deepEqual(pictures.map(node => attribute([...elements(node)].find(node => node.localName === "softEdge"), "rad")), [undefined, "25560", "50760"]);
});

it("rejects invalid soft-edge radii without replacing the saved document", async () => {
  const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-glow/odt-picture-draw-effects-png-soft2.odt", import.meta.url))));
  const content = new TextDecoder().decode(parts.get("content.xml"));
  assert.ok(content.includes('loext:softedge-radius="2pt"'));
  for (const radius of ["-0.001pt", "9999999999pt", "NaNpt"]) {
    parts.set("content.xml", new TextEncoder().encode(content.replace('loext:softedge-radius="2pt"', `loext:softedge-radius="${radius}"`)));
    const input = createStoredZipArchive(Object.fromEntries(parts)), saved = new TextEncoder().encode("previous document");
    const files = new Map([["/input.odt", input], ["/input.docx", saved]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/input.odt"], files);
    assert.equal(result.exitCode, 1, radius);
    assert.ok(result.stderr.includes("Invalid ODT"), result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual(files.get("/input.docx"), saved);
  }
});
