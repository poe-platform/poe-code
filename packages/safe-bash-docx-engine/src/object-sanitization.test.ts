import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { Volume } from "memfs";
import { expect, it } from "vitest";
import { writeArchive } from "./archive-write.js";
import { inspectDocumentObjects } from "./objects.js";
import { sanitizeDocument } from "./sanitize.js";
import { assertPackageLinks, readPackage } from "../tests/assertions.js";
import { publication } from "../tests/fixtures/object-publication.js";
import { r, w, textContext } from "../tests/fixtures/text.js";

const encoding = { order: "input", compression: "store" } as const;
const bold = '<w:r><w:rPr><w:b/></w:rPr><w:t>Keep this text</w:t></w:r>';
const payload = new Uint8Array([8, 3, 5]);
const relationships = (content: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${content}</Relationships>`;
const relationship = (id: string, kind: string, target: string) => `<Relationship Id="${id}" Type="${r}/${kind}" Target="${target}"/>`;
const carrier = (id: string, objectId: number, extra = "") => `<w:object xmlns:o="urn:schemas-microsoft-com:office:office"><o:OLEObject Type="Embed" ProgID="Package" ObjectID="${objectId}" r:id="${id}"/>${extra}</w:object>`;

async function fixture(ids: readonly string[], retained = false, boundary = "", header = false) {
  const objects = ids.map((id, index) => {
    const object = carrier(id, index, boundary === "preview" ? '<w:pict/>' : "");
    return `<w:r>${boundary === "opaque" ? '<w:object><w:t>Opaque</w:t></w:object>' : object}</w:r>`;
  }).join("");
  const types = '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/word/embeddings/item.bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>' + (boundary === "graph" ? '<Default Extension="dat" ContentType="application/octet-stream"/>' : "");
  const parts: Record<string, string | Uint8Array> = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>${types}${header ? '<Override PartName="/word/header.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' : ""}</Types>`,
    "_rels/.rels": relationships(relationship("document", "officeDocument", "word/document.xml") + '<Relationship Id="core" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'),
    "docProps/core.xml": '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Survey team</dc:creator></cp:coreProperties>',
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p>${bold}${boundary === "compound" ? `<w:hyperlink w:anchor="local">${objects}</w:hyperlink>` : objects}</w:p>${header ? '<w:sectPr><w:headerReference w:type="default" r:id="header"/></w:sectPr>' : ""}</w:body></w:document>`,
    "word/_rels/document.xml.rels": relationships([...new Set(ids)].map(id => relationship(id, "oleObject", "embeddings/item.bin")).join("") + (retained ? relationship("retained", "customXml", "embeddings/item.bin") : "") + (header ? relationship("header", "header", "header.xml") : "")),
    "word/embeddings/item.bin": payload
  };
  if (boundary === "graph") {
    parts["word/embeddings/_rels/item.bin.rels"] = relationships('<Relationship Id="side" Type="urn:example:sidecar" Target="sidecar.dat"/>');
    parts["word/embeddings/sidecar.dat"] = new Uint8Array([1, 2, 3]);
  }
  if (header) {
    parts["word/header.xml"] = `<w:hdr xmlns:w="${w}" xmlns:r="${r}"><w:p>${bold}<w:r>${carrier(ids[0]!, 99)}</w:r></w:p></w:hdr>`;
    parts["word/_rels/header.xml.rels"] = relationships(relationship(ids[0]!, "oleObject", "embeddings/item.bin"));
  }
  const volume = Volume.fromJSON({ "/archive": "" });
  await writeArchive({ comment: new Uint8Array(), members: Object.entries(parts).map(([name, value]) => ({
    name, bytes: typeof value === "string" ? new TextEncoder().encode(value) : value,
    directory: false, modified: new Date("2025-01-01Z")
  })) }, { async write(bytes) { volume.appendFileSync("/archive", bytes); } }, encoding, textContext);
  return new Uint8Array(volume.readFileSync("/archive") as Uint8Array);
}

it.each([
  { ids: ["payload", "payload"], retained: false, inPlace: false },
  { ids: ["payload", "alias"], retained: false, inPlace: false },
  { ids: ["payload", "payload"], retained: true, inPlace: false },
  { ids: ["payload", "alias"], retained: true, inPlace: false },
  { ids: ["payload", "payload"], retained: false, inPlace: true },
  { ids: ["payload", "alias"], retained: false, inPlace: true }
])("sanitizes shared embedded targets: %j", async ({ ids, retained, inPlace }) => {
  const input = await fixture(ids, retained), original = input.slice(), env = await publication(input);
  const before = readPackage(input), inventory = await inspectDocumentObjects(input, {}, textContext);
  expect(inventory.items).toHaveLength(2);
  const path = inPlace ? "/input.docx" : "/out/result.docx";
  if (!inPlace) await writeFuseFile(env.backing, path, new TextEncoder().encode("existing"));
  const result = await sanitizeDocument(input, {
    remove: ["objects"], input: { path: "/input.docx", stat: await statFusePath(env.backing, "/input.docx") },
    ...(inPlace ? { inPlace: true } : { output: path, force: true })
  }, { ...textContext, encoding, filesystem: env.fs });
  expect(result.actions).toEqual([{ category: "objects", action: "remove-supported-inert-object-carriers", affected: 2, records: inventory.items.map(item => item.location.token) }]);
  expect(result.removedRelationships).toEqual([...new Set(ids)].map(id => ({ owner: "/word/document.xml", id })));
  expect(result.removedParts).toEqual(retained ? [] : ["/word/embeddings/item.bin"]);
  const output = await readFuseFile(env.backing, path), parts = readPackage(output);
  assertPackageLinks(parts);
  const remaining = (await inspectDocumentObjects(output, {}, textContext)).items;
  expect(remaining.filter(item => item.location.value.path.length)).toEqual([]);
  expect(remaining.map(item => item.details.resource?.part)).toEqual(retained ? ["/word/embeddings/item.bin"] : []);
  const expectedXml = new TextDecoder().decode(before.get("word/document.xml"));
  expect(new TextDecoder().decode(parts.get("word/document.xml"))).toBe(ids.reduce((xml, id, index) => xml.replace(carrier(id, index), ""), expectedXml));
  expect(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels"))).toBe(relationships(retained ? relationship("retained", "customXml", "embeddings/item.bin") : ""));
  if (retained) expect(parts.get("word/embeddings/item.bin")).toEqual(payload);
  for (const [name, bytes] of before) if (!["word/document.xml", "word/_rels/document.xml.rels", "word/embeddings/item.bin", "[Content_Types].xml"].includes(name)) expect(parts.get(name)).toEqual(bytes);
  expect(input).toEqual(original);
  if (!inPlace) expect(await readFuseFile(env.backing, "/input.docx")).toEqual(original);
});

it("retires identical relationship IDs independently in different story owners", async () => {
  const input = await fixture(["payload", "payload"], false, "", true), env = await publication(input);
  const result = await sanitizeDocument(input, { remove: ["properties", "objects"], output: "/out/result.docx" }, { ...textContext, encoding, filesystem: env.fs });
  expect(result.actions.map(action => [action.category, action.affected])).toEqual([["properties", 1], ["objects", 3]]);
  expect(result.removedRelationships).toEqual([{ owner: "/word/document.xml", id: "payload" }, { owner: "/word/header.xml", id: "payload" }]);
  expect(result.removedParts).toEqual(["/word/embeddings/item.bin"]);
  const parts = readPackage(await readFuseFile(env.backing, "/out/result.docx"));
  assertPackageLinks(parts);
  expect(new TextDecoder().decode(parts.get("word/header.xml"))).toContain(bold);
  expect(new TextDecoder().decode(parts.get("word/header.xml"))).not.toContain("OLEObject");
  expect(new TextDecoder().decode(parts.get("docProps/core.xml"))).not.toContain("Survey team");
});

it.each(["preview", "compound", "opaque", "graph"])("preserves source and destination when shared objects have an unsupported %s boundary", async boundary => {
  const input = await fixture(["payload", "alias"], false, boundary), env = await publication(input);
  await writeFuseFile(env.backing, "/out/result.docx", new TextEncoder().encode("existing"));
  for (const inPlace of [false, true]) {
    await expect(sanitizeDocument(input, {
      remove: ["properties", "objects"], input: { path: "/input.docx", stat: await statFusePath(env.backing, "/input.docx") },
      ...(inPlace ? { inPlace: true } : { output: "/out/result.docx", force: true })
    }, { ...textContext, encoding, filesystem: env.fs })).rejects.toMatchObject({ code: "unsupported-edit" });
    expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
    expect(new TextDecoder().decode(await readFuseFile(env.backing, "/out/result.docx"))).toBe("existing");
  }
});

it.each([false, true])("preserves shared input and destination on final publication failure (in-place: %s)", async inPlace => {
  const input = await fixture(["payload", "alias"]), env = await publication(input);
  await writeFuseFile(env.backing, "/out/result.docx", new TextEncoder().encode("existing"));
  await expect(sanitizeDocument(input, {
    remove: ["properties", "objects"], input: { path: "/input.docx", stat: await statFusePath(env.backing, "/input.docx") },
    ...(inPlace ? { inPlace: true } : { output: "/out/result.docx", force: true })
  }, { ...textContext, encoding, filesystem: { ...env.fs, publish: async () => { throw new Error("Publication failed"); } } })).rejects.toMatchObject({ code: "sink-failure" });
  expect(await readFuseFile(env.backing, "/input.docx")).toEqual(input);
  expect(new TextDecoder().decode(await readFuseFile(env.backing, "/out/result.docx"))).toBe("existing");
});
