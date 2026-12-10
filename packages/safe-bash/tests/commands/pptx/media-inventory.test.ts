import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { trackFileOpens } from "./filesystem.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { after, before, mock } from "node:test";
import { createPresentation, createPptxCommandEngine, readMedia } from "safe-bash-pptx-engine";
import { compileJsonSchema } from "toolcraft-schema";
import { storedArchive } from "../../../../safe-bash-presentation-engine/tests/fixtures/archive.js";
import { pptxCommands } from "../../../src/commands/pptx/index.js";
import { toByteSource } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";
const context = {
  limits: { maxBytes: 65536, maxReads: 1000, chunkBytes: 512 },
  archiveLimits: {
    maxArchiveBytes: 65536,
    maxEntryBytes: 8192,
    maxTotalBytes: 32768,
    maxMembers: 32,
    maxPathBytes: 256,
    maxDepth: 16,
    maxPaxBytes: 1024,
    maxTextBytes: 8192,
    chunkSize: 512
  },
  xmlLimits: { maxBytes: 8192, maxNodes: 1000, maxDepth: 32 },
  relationshipLimits: { maxBytes: 8192, maxParts: 32, maxRelationships: 64 }
};
async function fixture(embedded = false) {
  const p = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const a = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = (body: string) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  const link = (id: string, type: string, target: string, external = false) =>
    `<Relationship Id="${id}" Type="${r}/${type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`;
  const files = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="mp4" ContentType="video/mp4"/></Types>',
    "_rels/.rels": rels(link("deck", "officeDocument", "deck.xml")),
    "deck.xml": `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="slide"/></p:sldIdLst></p:presentation>`,
    "_rels/deck.xml.rels": rels(link("slide", "slide", "slide.xml")),
    "slide.xml": `<p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="2" name="Harbor clip"/><p:nvPr><a:videoFile r:link="clip"/></p:nvPr></p:nvPicPr></p:pic></p:spTree></p:cSld></p:sld>`,
    "_rels/slide.xml.rels": rels(link("clip", "video", "file:///private/harbor.mp4", true))
  };
  if (embedded) {
    files["slide.xml"] =
      `<p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}" xmlns:m="http://schemas.microsoft.com/office/powerpoint/2010/main"><p:cSld><p:spTree><p:pic><p:nvPicPr><p:cNvPr id="2" name="Harbor&#10;clip"/><p:nvPr><a:videoFile r:link="clip"/><p:extLst><p:ext uri="media"><m:media r:embed="copy"><m:trim st="1" end="9"/><m:extLst><p:ext uri="tracks"><c:tracksInfo xmlns:c="http://schemas.microsoft.com/office/powerpoint/2017/3/main" displayLoc="media"><c:trackLst><c:track id="{C247D153-B815-401E-A23B-F7AFC390C120}" label="Harbor" r:embed="caption"/></c:trackLst></c:tracksInfo></p:ext></m:extLst></m:media></p:ext></p:extLst></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="poster"/></p:blipFill></p:pic></p:spTree></p:cSld><p:timing><p:tnLst><p:video><p:cMediaNode vol="50000"><p:cTn id="8"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cMediaNode></p:video></p:tnLst></p:timing></p:sld>`;
    files["_rels/slide.xml.rels"] = rels(
      link("clip", "video", "clip.mp4") +
        '<Relationship Id="copy" Type="http://schemas.microsoft.com/office/2007/relationships/media" Target="clip.mp4"/>' +
        link("poster", "image", "poster.png") +
        '<Relationship Id="caption" Type="http://schemas.microsoft.com/office/2017/04/relationships/track" Target="caption.vtt"/>'
    );
    Object.assign(files, {
      "clip.mp4": "tiny original clip",
      "poster.png": "tiny original poster",
      "caption.vtt": "WEBVTT\n\n00:00.000 --> 00:01.000\nHarbor\n"
    });
  }
  const bytes = storedArchive(
    Object.entries(files).map(([name, xml]) => ({ name, bytes: new TextEncoder().encode(xml) }))
  );
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({ "/work/harbor deck.pptx": Buffer.from(bytes) })) {
    if (content === null) await mkdirFusePath(volume, path, { recursive: true });
    else await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const reads: string[] = [];
  const fs = trackFileOpens(volume, reads);
  const shell = new Shell({ fs, cwd: "/work" }).use(
    pptxCommands({
      engine: createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 65536 })
    })
  );
  return { shell, reads, bytes };
}
test("pptx media reads use the injected filesystem and retain inert external targets", async () => {
  const f = await fixture();
  const schema = await f.shell.exec("pptx schema media get --json");
  assert.equal(schema.exitCode, 0, schema.stdout + schema.stderr);
  const result = await f.shell.exec(
    "pptx media get 'harbor deck.pptx' --slide 1 --shape 'Harbor clip' --json"
  );
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const envelope = JSON.parse(result.stdout);
  assert.equal(
    compileJsonSchema(JSON.parse(schema.stdout).data.operations["media.get"].result).validate(
      envelope
    ).ok,
    true
  );
  assert.equal(envelope.operation, "media.get");
  assert.equal(envelope.affected, 0);
  assert.equal(envelope.data.playbackVerified, false);
  assert.equal(envelope.data.occurrences.length, 1);
  assert.equal(envelope.data.occurrences[0].shapeName, "Harbor clip");
  assert.equal(envelope.data.occurrences[0].relationships[0].target, "file:///private/harbor.mp4");
  assert.equal(envelope.data.occurrences[0].relationships[0].sha256, null);
  assert.deepEqual(
    envelope.data,
    await readMedia(f.bytes, { slide: 1, shape: "Harbor clip" }, context)
  );
  assert.deepEqual(f.reads, ["/work/harbor deck.pptx"]);
  const human = await f.shell.exec("pptx media list 'harbor deck.pptx'");
  assert.equal(human.exitCode, 0);
  assert.ok(human.stdout.includes("Harbor clip"));
  assert.ok(human.stdout.includes("does not prove playback"));
});
test("pptx media supports stdin and bounded output without publication", async () => {
  const f = await fixture();
  const result = await f.shell.exec("pptx media list - --json", { stdin: toByteSource(f.bytes) });
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.deepEqual(f.reads, []);
  const bounded = await f.shell.exec(
    "pptx media list 'harbor deck.pptx' --json --limit maxOutputBytes=512"
  );
  assert.notEqual(bounded.exitCode, 0);
  const invalid = await f.shell.exec(
    "pptx media list 'harbor deck.pptx' --output changed.pptx --json"
  );
  assert.equal(invalid.exitCode, 2);
});

test("pptx media retains dual bindings, posters and associated timing in a closed schema", async () => {
  const f = await fixture(true);
  const result = await f.shell.exec("pptx media get 'harbor deck.pptx' --json");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  const envelope = JSON.parse(result.stdout);
  const schema = JSON.parse((await f.shell.exec("pptx schema media get --json")).stdout).data
    .operations["media.get"].result;
  assert.equal(compileJsonSchema(schema).validate(envelope).ok, true);
  const item = envelope.data.occurrences[0];
  assert.deepEqual(
    item.relationships.map((edge: { relationshipId: string }) => edge.relationshipId),
    ["clip", "copy"]
  );
  assert.deepEqual(
    item.relationships.map((edge: { mediaPart: string }) => edge.mediaPart),
    ["/clip.mp4", "/clip.mp4"]
  );
  assert.equal(
    item.relationships[0].sha256,
    createHash("sha256").update("tiny original clip").digest("hex")
  );
  assert.equal(item.posters[0].mediaPart, "/poster.png");
  assert.ok(item.timing.some((entry: { xml: string }) => entry.xml.includes('vol="50000"')));
  assert.ok(item.playback.some((entry: { xml: string }) => entry.xml.includes('st="1"')));
  assert.ok(
    item.captions.some((entry: { relationships: { mediaPart: string }[] }) =>
      entry.relationships.some((edge) => edge.mediaPart === "/caption.vtt")
    )
  );
  assert.equal(envelope.data.media.length, 1);
  assert.equal(envelope.data.playbackVerified, false);
  const human = await f.shell.exec("pptx media list 'harbor deck.pptx'");
  assert.ok(human.stdout.includes('"Harbor\\nclip"'));
  assert.ok(human.stdout.includes("2 embedded, 0 linked"));
});

before(() => {
  const timer = globalThis.setTimeout;
  mock.method(globalThis, "setTimeout", ((callback: () => void, delay?: number) =>
    delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
after(() => mock.restoreAll());
test("pptx media insertion and replacement share SDK behavior through explicit virtual bytes", async () => {
  const clip = new Uint8Array([
    0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0, 105, 115, 111, 109
  ]);
  const poster = new Uint8Array([
    71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 128, 0, 0, 0, 0, 0, 255, 255, 255, 44, 0, 0, 0, 0, 1, 0, 1,
    0, 0, 2, 2, 68, 1, 0, 59
  ]);
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({
    "/work/deck.pptx": Buffer.from(await createPresentation({ slides: [{}] }, context)),
    "/work/clip.mp4": Buffer.from(clip),
    "/work/poster.gif": Buffer.from(poster)
  })) {
    if (content === null) await mkdirFusePath(volume, path, { recursive: true });
    else await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  const fs = { ...volume };
  const shell = new Shell({ fs, cwd: "/work" }).use(
    pptxCommands({
      engine: createPptxCommandEngine({ context, maxOutputBytes: 65536, maxArgumentBytes: 65536 })
    })
  );
  const added = await shell.exec(
    "pptx media add deck.pptx --slide 1 --file clip.mp4 --poster poster.gif --kind video --mime-type video/mp4 --left 0emu --top 0emu --width 1in --height 1in --trim-start 3 --trim-end 20 --loop true --volume 30000 --output -"
  );
  assert.equal(added.exitCode, 0, added.stderr);
  await writeFuseFile(volume, "/work/added.pptx", Buffer.from(added.stdoutBytes));
  const inventory = await readMedia(added.stdoutBytes, {}, context);
  assert.equal(inventory.occurrences.length, 1);
  assert.equal(inventory.occurrences[0]!.kind, "video");
  assert.equal(inventory.occurrences[0]!.posters[0]!.contentType, "image/gif");
  assert.equal(inventory.media[0]!.sha256, createHash("sha256").update(clip).digest("hex"));
  const replaced = await shell.exec(
    `pptx media replace added.pptx --slide 1 --shape '${inventory.occurrences[0]!.shapeName}' --file clip.mp4 --poster poster.gif --shared --output -`
  );
  assert.equal(replaced.exitCode, 0, replaced.stderr);
  const replacement = await readMedia(replaced.stdoutBytes, {}, context);
  assert.deepEqual(replacement.occurrences[0]!.timing, inventory.occurrences[0]!.timing);
  const missing = await shell.exec(
    "pptx media add deck.pptx --slide 1 --file clip.mp4 --kind video --mime-type video/mp4 --left 0emu --top 0emu --width 1in --height 1in --output - --json"
  );
  assert.equal(missing.exitCode, 2);
});
