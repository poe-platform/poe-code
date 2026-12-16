import { expect, it } from "vitest";
import { Volume } from "memfs";
import { replaceDocumentImage } from "./image-replacement.js";
import { readDocumentArchive } from "./admission.js";
import { inspectDocumentImages } from "./images.js";
import { replacementFixture, replacementBinary, replacementContext, rewriteReplacementFixture } from "../tests/fixtures/image-replacement.js";
import { svgPairFixture, svgBinary, staticSvg } from "../tests/fixtures/svg-image.js";
import { rasterGif, rasterJpeg } from "../tests/fixtures/raster.js";
import { DocumentPackage } from "./package.js";
import { ResourceLimitError } from "./archive.js";

it.each([false, true])("replaces both SVG and fallback bytes without detaching the picture (%s)", async strict => {
  const input = await svgPairFixture(strict), volume = Volume.fromJSON({ "/out": "" });
  const vector = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>');
  const result = await replaceDocumentImage(input, {
    operation: "images.replace",
    options: { image: 1, file: svgBinary(vector), fallback: svgBinary(rasterGif()), output: "-" }
  }, { ...replacementContext, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  expect(result.changed).toBe(true);
  expect(result.changes).toHaveLength(1);
  const bytes = new Uint8Array(volume.readFileSync("/out") as Uint8Array);
  const archive = await readDocumentArchive(bytes, replacementContext);
  expect(archive.members.filter(member => member.name.includes("/media/"))).toHaveLength(2);
  expect(archive.members.find(member => member.name.endsWith(".svg"))?.bytes).toEqual(vector);
  expect(archive.members.find(member => member.name.endsWith(".gif"))?.bytes).toEqual(rasterGif());
  const inventory = await inspectDocumentImages(bytes, { operation: "images.list" }, replacementContext);
  expect(inventory.items).toHaveLength(1);
  expect(inventory.items?.[0]?.details).toMatchObject({ mime: "image/gif", placement: "inline", widthEmu: 12700, heightEmu: 12700 });
  expect(inventory.items?.[0]?.details.alternateParts).toHaveLength(1);
  expect(inventory.items?.[0]?.details.fallbackPart).toBe(inventory.items?.[0]?.details.part);
});

it.each([false, true])("preserves other SVG owners and dormant incoming relationships (%s)", async shared => {
  const input = await rewriteReplacementFixture(await svgPairFixture(), files => {
    const xml = new TextDecoder().decode(files.get("word/document.xml"));
    const start = xml.indexOf("<wi:r "), end = xml.indexOf("</wi:r>", start) + 7;
    files.set("word/document.xml", new TextEncoder().encode(xml.slice(0, end) + xml.slice(start, end).replace('id="1"', 'id="2"') + xml.slice(end)));
    files.set("word/dormant.xml", new TextEncoder().encode("<root/>"));
    files.set("[Content_Types].xml", new TextEncoder().encode(new TextDecoder().decode(files.get("[Content_Types].xml")).replace("</Types>", '<Override PartName="/word/dormant.xml" ContentType="application/xml"/></Types>')));
    files.set("word/_rels/dormant.xml.rels", new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="keep" Type="urn:inert" Target="media/vector.svg"/></Relationships>'));
  });
  const volume = Volume.fromJSON({ "/out": "" });
  const vector = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><rect width="3"/></svg>');
  const result = await replaceDocumentImage(input, {
    operation: "images.replace", options: { image: 1, shared, file: svgBinary(vector), fallback: svgBinary(rasterGif()), output: "-" }
  }, { ...replacementContext, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  expect(result.changes).toHaveLength(shared ? 2 : 1);
  const bytes = new Uint8Array(volume.readFileSync("/out") as Uint8Array);
  const archive = await readDocumentArchive(bytes, replacementContext);
  const graph = new DocumentPackage(archive, replacementContext.limits);
  expect(graph.getPart("/word/media/vector.svg").bytes).toEqual(staticSvg);
  const inventory = await inspectDocumentImages(bytes, { operation: "images.list" }, replacementContext);
  expect(inventory.items).toHaveLength(2);
  expect(graph.getPart(inventory.items![0]!.details.alternateParts[0]!).bytes).toEqual(vector);
  expect(graph.getPart(inventory.items![1]!.details.alternateParts[0]!).bytes).toEqual(shared ? vector : staticSvg);
  expect(inventory.items![1]!.details.mime).toBe(shared ? "image/gif" : "image/png");
});

it("uses the fallback physical ratio for SVG replacement resizing", async () => {
  const volume = Volume.fromJSON({ "/out": "" });
  await replaceDocumentImage(await svgPairFixture(true), {
    operation: "images.replace", options: { image: 1, file: svgBinary(), fallback: svgBinary(rasterJpeg(4, 6, [1, 144, 72])), width: { value: 1, unit: "in" }, output: "-" }
  }, { ...replacementContext, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  const inventory = await inspectDocumentImages(new Uint8Array(volume.readFileSync("/out") as Uint8Array), { operation: "images.list" }, replacementContext);
  expect(inventory.items?.[0]?.details).toMatchObject({ widthEmu: 914400, heightEmu: 2743200, mime: "image/jpeg" });
});

it("rejects linked or duplicate alternates before reading either replacement", async () => {
  const duplicate = await rewriteReplacementFixture(await svgPairFixture(), files => {
    const xml = new TextDecoder().decode(files.get("word/document.xml"));
    const start = xml.indexOf("<s:svgBlip"), end = xml.indexOf("/>", start) + 2;
    files.set("word/document.xml", new TextEncoder().encode(xml.slice(0, end) + xml.slice(start, end) + xml.slice(end)));
  });
  let reads = 0, writes = 0;
  for (const input of [await svgPairFixture(false, true), duplicate]) {
    await expect(replaceDocumentImage(input, {
      operation: "images.replace", options: { image: 1, file: { kind: "vfs", path: "/vector.svg", capability: "test" }, fallback: svgBinary(rasterGif()), output: "-" }
    }, { ...replacementContext, binaryResolver: { capability: "test", async *open() { reads++; yield staticSvg; } }, stdout: { async write() { writes++; } } })).rejects.toMatchObject({ code: "unsupported-edit" });
  }
  expect(reads).toBe(0); expect(writes).toBe(0);
});

it("rejects unsafe SVG before fallback acquisition and bounds the combined pair", async () => {
  const input = await svgPairFixture(); let reads = 0, writes = 0;
  const context = { ...replacementContext, binaryResolver: { capability: "test", async *open() { reads++; yield rasterGif(); } }, stdout: { async write() { writes++; } } };
  await expect(replaceDocumentImage(input, {
    operation: "images.replace", options: { image: 1, file: svgBinary(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>')), fallback: { kind: "vfs", path: "/fallback.gif", capability: "test" }, output: "-" }
  }, context)).rejects.toMatchObject({ code: "unsupported-edit" });
  expect(reads).toBe(0);
  await expect(replaceDocumentImage(input, {
    operation: "images.replace", options: { image: 1, file: svgBinary(), fallback: svgBinary(rasterGif()), output: "-", limit: [{ name: "embeddedMediaBytes", value: staticSvg.length + rasterGif().length - 1 }] }
  }, context)).rejects.toBeInstanceOf(ResourceLimitError);
  expect(writes).toBe(0);
});

it("closes a cancelled fallback producer without publishing", async () => {
  const input = await svgPairFixture(), controller = new AbortController(); let closed = 0, writes = 0;
  await expect(replaceDocumentImage(input, {
    operation: "images.replace", options: { image: 1, file: svgBinary(), fallback: { kind: "vfs", path: "/fallback.gif", capability: "test" }, output: "-" }
  }, { ...replacementContext, signal: controller.signal, binaryResolver: { capability: "test", async *open() { try { controller.abort(); yield rasterGif(); } finally { closed++; } } }, stdout: { async write() { writes++; } } })).rejects.toMatchObject({ code: "cancelled" });
  expect(closed).toBe(1); expect(writes).toBe(0);
});

it.each([false, true])("replaces a raster with an SVG pair using explicit shared intent (%s)", async shared => {
  const volume = Volume.fromJSON({ "/out": "" });
  const result = await replaceDocumentImage(await replacementFixture(), {
    operation: "images.replace", options: { image: 1, shared, file: svgBinary(), fallback: replacementBinary(), output: "-" }
  }, { ...replacementContext, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  expect(result.changes).toHaveLength(shared ? 2 : 1);
  const bytes = new Uint8Array(volume.readFileSync("/out") as Uint8Array);
  const archive = await readDocumentArchive(bytes, replacementContext);
  expect(archive.members.find(member => member.name.endsWith(".svg"))?.bytes).toEqual(staticSvg);
  const inventory = await inspectDocumentImages(bytes, { operation: "images.list" }, replacementContext);
  expect(inventory.items).toHaveLength(2);
  expect(inventory.items?.[0]?.details.alternateParts).toHaveLength(1);
  expect(inventory.items?.[1]?.details.alternateParts).toHaveLength(shared ? 1 : 0);
  for (const item of inventory.items ?? []) expect(item.details).toMatchObject({ widthEmu: 1828800, heightEmu: 914400, alt: "Preserved description" });
});
