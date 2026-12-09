import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import * as api from "../../src/sdk.js";
import type * as compiledTypes from "safe-bash-command-docx/sdk";
import { compiledPublicRuntime } from "../tests/compiled-public-runtime.js";
const native = await compiledPublicRuntime as unknown as typeof compiledTypes;
import { textContext } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
import { joinBytes, pngChunk, rasterPng } from "../../../safe-bash-docx-engine/tests/fixtures/raster.js";
import { readPackage, xmlStructure } from "../../../safe-bash-docx-engine/tests/assertions.js";

const encode = (value: string) => new TextEncoder().encode(value);
function replacementPng(color: "rgb" | "rgba") {
  const header = new Uint8Array(13), dimensions = new DataView(header.buffer); dimensions.setUint32(0, 1); dimensions.setUint32(4, 1); header.set([8, color === "rgb" ? 2 : 6], 8);
  const row = Uint8Array.from([0, 35, 80, 120, ...(color === "rgba" ? [255] : [])]);
  let a = 1, b = 0; for (const byte of row) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  const checksum = new Uint8Array(4); new DataView(checksum.buffer).setUint32(0, (b << 16 | a) >>> 0);
  const compressed = joinBytes(Uint8Array.from([120, 1, 1, row.length, 0, 255 - row.length, 255]), row, checksum);
  return joinBytes(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header), pngChunk("IDAT", compressed), pngChunk("IEND", new Uint8Array()));
}
async function pictureFixture(strict: boolean, kind: "docx" | "dotx", codec: "utf8" | "utf16le" | "utf16be", scenario: "rgb" | "foreign-urn-role" | "foreign-http-role" | "foreign-nonsuffix-role", product: typeof api | typeof native) {
  const context = { signal: textContext.signal, limits: textContext.limits, encoding: { order: "input", compression: "store" } as const };
  const w = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const r = strict ? "http://purl.oclc.org/ooxml/officeDocument/relationships" : "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const a = strict ? "http://purl.oclc.org/ooxml/drawingml/main" : "http://schemas.openxmlformats.org/drawingml/2006/main";
  const wp = strict ? "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing" : "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
  const pic = strict ? "http://purl.oclc.org/ooxml/drawingml/picture" : "http://schemas.openxmlformats.org/drawingml/2006/picture";
  const pr = "http://schemas.openxmlformats.org/package/2006/relationships";
  const drawing = (id: number) => `<w:r><w:drawing><d:inline xmlns:d="${wp}" xmlns:a="${a}" xmlns:p="${pic}"><d:extent cx="3600" cy="7200"/><d:docPr id="${id}" name="Owned original" descr="Retained blue"/><a:graphic><a:graphicData uri="${pic}"><p:pic><p:nvPicPr/><p:blipFill><a:blip r:embed="old"/><a:srcRect l="500"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:ext cx="3600" cy="7200"/></a:xfrm></p:spPr></p:pic></a:graphicData></a:graphic></d:inline></w:drawing></w:r>`;
  const old = rasterPng(), replacement = replacementPng("rgb");
  const pictureBytes = replacement;
  const content = drawing(17);
  const parts = new Map<string, Uint8Array>([
    ["[Content_Types].xml", encode(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/archive/master.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind === "dotx" ? "template" : "document"}.main+xml"/><Override PartName="/archive/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>`)],
    ["_rels/.rels", encode(`<Relationships xmlns="${pr}"><Relationship Id="main" Type="${r}/officeDocument" Target="archive/master.xml"/></Relationships>`)],
    ["archive/_rels/master.xml.rels", encode(`<Relationships xmlns="${pr}"><Relationship Id="old" Type="${scenario === "foreign-urn-role" ? "urn:unverified/image" : scenario === "foreign-http-role" ? "https://example.invalid/relationships/image" : scenario === "foreign-nonsuffix-role" ? "urn:unverified:image" : r + "/image"}" Target="media/original.png"/><Relationship Id="settings" Type="${r}/settings" Target="settings.xml"/><Relationship Id="audit" Type="urn:original:inert" Target="https://example.invalid/no-fetch" TargetMode="External"/><!--edges retain--><?audit edges?></Relationships>`)],
    ["archive/master.xml", encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p><w:r><w:t>Outside 海🌊</w:t></w:r></w:p><w:p><w:sdt><w:sdtPr><w:id w:val="7"/><w:tag w:val="picture"/><w:picture/><w:showingPlcHdr><!--placeholder retain 海🌊--><?audit   placeholder exact  ?></w:showingPlcHdr><w:placeholder><w:docPart w:val="Retained definition"/></w:placeholder><!--properties retain--><?audit properties?></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>${drawing(18)}</w:p><!--body retain--><?audit body?></w:body></w:document>`)],
    ["archive/settings.xml", encode(`<w:settings xmlns:w="${w}"><w:compat/><!--settings retain--></w:settings>`)],
    ["archive/media/original.png", old]
  ]);
  const decoding = codec === "utf8" ? "utf-8" : codec === "utf16le" ? "utf-16le" : "utf-16be";
  for (const [name, bytes] of parts) if (name.endsWith(".xml") || name.endsWith(".rels")) {
    const originalXml = new TextDecoder().decode(bytes);
    if (codec !== "utf8") { const buffer = Buffer.from("\ufeff" + originalXml, "utf16le"); if (codec === "utf16be") buffer.swap16(); parts.set(name, new Uint8Array(buffer)); }
    expect(new TextDecoder(decoding, { fatal: true }).decode(parts.get(name)!)).toBe(originalXml);
  }
  const memory = Volume.fromJSON({ "/input": "" }); await product.writeArchive({ comment: new Uint8Array(), members: [...parts].map(([name, bytes]) => ({ name, bytes, directory: false, modified: new Date("1980-01-01T00:00:00Z") })) }, { async write(bytes: Uint8Array) { memory.appendFileSync("/input", bytes); } }, context.encoding, context);
  return { input: new Uint8Array(memory.readFileSync("/input") as Buffer), parts, drawing, pr, r, decoding, pictureBytes, replacement };
}
const fixtures = new Map<string, ReturnType<typeof pictureFixture>>();

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const codec of ["utf8", "utf16le", "utf16be"] as const)
for (const mode of ["read", "fill"] as const)
for (const scenario of ["rgb", "foreign-urn-role", "foreign-http-role", "foreign-nonsuffix-role"] as const)
for (const route of ["sdk", "native-sdk", "cli", "native-cli", "sdk-batch", "native-sdk-batch", "cli-batch", "native-cli-batch"] as const)
it(`exact native picture relationship role ${scenario}; mode=${mode}; codec=${codec}; strict=${strict}; kind=${kind}; route=${route}`, async () => {
  const product = route.startsWith("native") ? native : api, context = { signal: textContext.signal, limits: textContext.limits, encoding: { order: "input", compression: "store" } as const };
  const key = JSON.stringify([strict, kind, codec, scenario, route.startsWith("native")]);
  let pendingFixture = fixtures.get(key);
  if (!pendingFixture) { pendingFixture = pictureFixture(strict, kind, codec, scenario, product); fixtures.set(key, pendingFixture); }
  const { input: fixtureInput, parts, drawing, pr, r, decoding, pictureBytes, replacement } = await pendingFixture;
  const input = fixtureInput.slice(), original = input.slice(), rejected = scenario !== "rgb";
  const memory = Volume.fromJSON({ "/input": Buffer.from(input), "/output": "" });
  if (mode === "read") {
    let result: api.ControlReadData;
    const operations = [{ operation: "controls.list", arguments: { control: 1 } }];
    if (route.includes("sdk")) {
      const pending = route.endsWith("batch") ? product.executeDocumentBatch(input, { version: 1, operations }, { dryRun: true }, context) : product.inspectDocumentControls(input, { control: 1 }, context);
      if (rejected) await expect(pending).rejects.toMatchObject({ code: "invalid-package", diagnostics: expect.arrayContaining([expect.objectContaining({ code: "relationship-type" })]) });
      else { const response = await pending; if (route.endsWith("batch")) { const batch = response as api.DocumentBatchData; expect(batch.publication).toBeNull(); result = batch.results[0]!.data as api.ControlReadData; } else result = response as api.ControlReadData; }
    } else {
      const fs = createMemoryFuseFileSystem(), destination = encode("Retained destination"); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input); await writeFuseFile(fs, "/output", destination); await writeFuseFile(fs, "/ops", encode(JSON.stringify({ version: 1, operations })));
      const shell = new Shell({ fs }).use(docxCommands({ engine: product.createDocxInspectionCommandEngine({ limits: context.limits }) }));
      try { const response = await shell.exec((route.endsWith("batch") ? "docx batch /input --ops-file /ops --dry-run" : "docx controls list /input --control 1") + " --json"); expect(response.exitCode, response.stdout + response.stderr).toBe(rejected ? 1 : 0); const envelope = JSON.parse(response.stdout); if (rejected) expect(envelope).toMatchObject({ ok: false, data: null, affected: 0, errors: [{ code: "invalid-package" }] }); else { result = route.endsWith("batch") ? envelope.data.results[0].data : envelope.data; if (route.endsWith("batch")) expect(envelope.data.publication).toBeNull(); } expect(await readFuseFile(fs, "/input")).toEqual(original); expect(await readFuseFile(fs, "/output")).toEqual(destination); } finally { await shell.dispose(); }
    }
    if (!rejected) { expect(result!.items).toHaveLength(1); expect(result!.items[0]).toMatchObject({ kind: "picture", support: "supported", value: { relationshipId: "old", external: false, contentType: "image/png" }, reason: null }); }
    expect(input).toEqual(original); expect(readPackage(input)).toEqual(parts); expect(memory.statSync("/output").size).toBe(0); return;
  }
  const file = { kind: "bytes" as const, base64: Buffer.from(pictureBytes).toString("base64") };
  const batch = { version: 1, operations: [{ operation: "controls.set", arguments: { control: 1, file } }] };
  if (route.includes("sdk")) {
    const sink = { async write(bytes: Uint8Array) { memory.appendFileSync("/output", bytes); } };
    const pending = route.endsWith("batch") ? product.executeDocumentBatch(input, batch, { output: "-" }, { ...context, stdout: sink }) : product.editDocumentControls(input, { control: 1, file, output: "-" }, { ...context, stdout: sink });
    if (rejected) await expect(pending).rejects.toMatchObject({ code: "invalid-package" });
    else expect(await pending).toMatchObject(route.endsWith("batch") ? { publication: { changed: true } } : { changed: true });
  } else {
    const fs = createMemoryFuseFileSystem(), retained = encode("Retained destination"); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input); await writeFuseFile(fs, "/output", retained); await writeFuseFile(fs, "/new pixel.png", pictureBytes); await writeFuseFile(fs, "/ops", encode(JSON.stringify(batch)));
    const shell = new Shell({ fs }).use(docxCommands({ engine: product.createDocxInspectionCommandEngine({ limits: context.limits }) }));
    try {
      const response = await shell.exec((route.endsWith("batch") ? "docx batch /input --ops-file /ops" : "docx controls set /input --control 1 --file '/new pixel.png'") + " --output /output --force --json"); expect(response.exitCode, response.stdout + response.stderr).toBe(rejected ? 1 : 0);
      if (rejected) { expect(JSON.parse(response.stdout)).toMatchObject({ ok: false, data: null, affected: 0, errors: [{ code: "invalid-package" }] }); expect(await readFuseFile(fs, "/output")).toEqual(retained); }
      else { expect(JSON.parse(response.stdout)).toMatchObject(route.endsWith("batch") ? { ok: true, data: { publication: { changed: true } } } : { ok: true, data: { changed: true } }); memory.writeFileSync("/output", await readFuseFile(fs, "/output")); }
      expect(await readFuseFile(fs, "/input")).toEqual(original); expect(await readFuseFile(fs, "/new pixel.png")).toEqual(pictureBytes);
    } finally { await shell.dispose(); }
  }
  expect(input).toEqual(original); expect(readPackage(input)).toEqual(parts);
  if (rejected) { expect(memory.statSync("/output").size).toBe(0); return; }
  const output = new Uint8Array(memory.readFileSync("/output") as Buffer), after = readPackage(output), images = [...after.keys()].filter(name => name.endsWith(".png"));
  expect(images).toHaveLength(2); expect(after.get(images.find(name => name !== "archive/media/original.png")!)).toEqual(replacement);
  for (const [name, bytes] of parts) if (!["archive/master.xml", "archive/_rels/master.xml.rels", "[Content_Types].xml"].includes(name)) expect(after.get(name), name).toEqual(bytes);
  const xml = new TextDecoder(decoding, { fatal: true }).decode(after.get("archive/master.xml")!); expect(xml).toContain("<!--placeholder retain 海🌊--><?audit   placeholder exact  ?>");
  if (codec !== "utf8") for (const name of ["archive/master.xml", "archive/_rels/master.xml.rels", "[Content_Types].xml"]) expect([...after.get(name)!.slice(0, 2)]).toEqual(codec === "utf16be" ? [254, 255] : [255, 254]); expect(xml).toContain(drawing(18)); expect(xml).toContain('cx="3600" cy="7200"'); expect(xml).toContain('<a:srcRect l="500"/>'); expect(xml).toContain('descr="Retained blue"'); expect(xml).toContain("Retained definition"); expect(xml).not.toContain("showingPlcHdr");
  expect(xml).toContain("<!--properties retain--><?audit properties?>"); expect(xml).toContain("<!--body retain--><?audit body?>");
  const edges = xmlStructure(encode(new TextDecoder(decoding, { fatal: true }).decode(after.get("archive/_rels/master.xml.rels")!))).children.find(child => typeof child !== "string"); if (!edges || typeof edges === "string") throw new Error("Missing native relationship root");
  expect(edges.children.filter(child => typeof child !== "string" && child.name === `{${pr}}Relationship`)).toEqual(expect.arrayContaining([{ name: `{${pr}}Relationship`, attributes: { "{}Id": "old", "{}Type": `${r}/image`, "{}Target": "media/original.png" }, children: [] }, { name: `{${pr}}Relationship`, attributes: { "{}Id": "audit", "{}Type": "urn:original:inert", "{}Target": "https://example.invalid/no-fetch", "{}TargetMode": "External" }, children: [] }]));
  const snapshot = (await product.inspectDocumentControls(output, {}, context)).items[0]!; expect(snapshot).toMatchObject({ kind: "picture", id: "7", tag: "picture", placeholder: false, value: { external: false, contentType: "image/png" } }); expect((snapshot.value as api.ControlPicture).relationshipId).not.toBe("old");
  expect((await product.validateDocument(output, context)).valid).toBe(true); expect((await product.extractDocumentText(output, context)).text).toBe("Outside 海🌊\n"); expect(input).toEqual(original);
});
