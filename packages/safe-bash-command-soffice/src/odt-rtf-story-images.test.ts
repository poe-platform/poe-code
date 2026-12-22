import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import {decodeJpegToStorage, decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

// Exact ODTs and saved RTFs from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Reference story pictures
// have recoverable pixels but do not render on its PDF reread: this tests storage.
const fixtures = readZipArchiveEntries(readFileSync(new URL("./fixtures/odt-rtf-story-images.zip", import.meta.url)));
type Story = "body" | "header" | "footer";
type Picture = {story: Story; controls: Map<string, number | undefined>; hex: string};
const expected: {name: string; story: Story; inputSHA256: string; pictures: {widthPoints: number; heightPoints: number; size: number[]; pixelsSHA256: string}[]}[] = JSON.parse(new TextDecoder().decode(fixtures.get("expected.json")));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// Independently tokenize balanced RTF destinations, including nested SHAPE
// fillBlip pictures and the reference's empty placeholder pict groups.
async function inspect(bytes: Uint8Array) {
  const stack: {story: Story; ignored: boolean; picture?: Picture}[] = [];
  const pictures: Picture[] = [], text = {body: "", header: "", footer: ""};
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") { stack.push({...stack.at(-1) ?? {story: "body", ignored: false}}); continue; }
    const group = stack.at(-1);
    assert.ok(group, "tokens stay inside the root group");
    if (token.kind === "close") {
      stack.pop();
      if (group.picture && group.picture !== stack.at(-1)?.picture && group.picture.hex) {
        assert.equal(group.picture.hex.length % 2, 0);
        pictures.push(group.picture);
        text[group.story] += "[image]";
      }
    } else if (token.kind === "control") {
      if (token.name === "header" || token.name === "footer") group.story = token.name;
      if (["fonttbl", "colortbl", "stylesheet", "info"].includes(token.name)) group.ignored = true;
      if (token.name === "pict") group.picture = {story: group.story, controls: new Map(), hex: ""};
      if (group.picture && group.picture !== stack.at(-2)?.picture) group.picture.controls.set(token.name, token.parameter);
    } else if (token.kind === "byte") {
      const char = String.fromCharCode(token.byte);
      if (group.picture && group.picture !== stack.at(-2)?.picture) {
        if (char.trim()) {
          assert.ok("0123456789abcdefABCDEF".includes(char), "picture payload is hex");
          group.picture.hex += char;
        }
      } else if (!group.picture && !group.ignored) text[group.story] += char;
    }
  }
  assert.equal(stack.length, 0, "balanced RTF groups");
  return {pictures, text};
}

async function pixels(picture: Picture) {
  const bytes = Buffer.from(picture.hex, "hex");
  let width: number, height: number, rgba: Uint8Array;
  // The recorded SHAPE fillBlip labels JPEG bytes as pngblip. Decode the
  // actual payload; our output's matching format control is checked below.
  if (bytes[0] === 137) {
    const image = decodePngImage(bytes);
    width = image.width; height = image.height; rgba = image.data;
  } else {
    assert.equal(bytes[0], 255); assert.equal(bytes[1], 216);
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
    try {
      const image = await decodeJpegToStorage({size: bytes.length, async read(offset, length) {return bytes.subarray(offset, offset + length);}}, storage, signal);
      width = image.width; height = image.height;
      rgba = new Uint8Array(await storage.read(image.position, width * height * 4));
    } finally {await storage.close(); await fs.destroy();}
  }
  const rgb = rgba.filter((_, index) => index % 4 !== 3);
  return {size: [width, height], pixelsSHA256: hash(rgb)};
}

for (const fixture of expected) test(`ODT RTF preserves story image content and order: ${fixture.name}`, async () => {
  const input = fixtures.get(fixture.name + ".odt")!;
  assert.equal(hash(input), fixture.inputSHA256);
  const reference = await inspect(fixtures.get(fixture.name + ".rtf")!);
  assert.equal(reference.pictures.length, fixture.pictures.length);
  for (const [index, picture] of reference.pictures.entries()) {
    assert.equal(picture.story, fixture.story);
    const {size, pixelsSHA256} = fixture.pictures[index]!;
    assert.deepEqual(await pixels(picture), {size, pixelsSHA256}, "recorded WASM pixels");
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const output = await inspect(await readFuseFile(fs, "/input.rtf"));
    assert.equal(output.pictures.length, fixture.pictures.length);
    for (const [index, picture] of output.pictures.entries()) {
      const {size, pixelsSHA256, widthPoints, heightPoints} = fixture.pictures[index]!;
      assert.equal(picture.story, fixture.story);
      assert.ok(picture.controls.has(picture.hex.startsWith("ffd8") ? "jpegblip" : "pngblip"));
      assert.deepEqual(await pixels(picture), {size, pixelsSHA256}, "exported pixels");
      assert.equal(picture.controls.get("picw"), size[0]);
      assert.equal(picture.controls.get("pich"), size[1]);
      assert.equal(picture.controls.get("picwgoal"), widthPoints * 20);
      assert.equal(picture.controls.get("pichgoal"), heightPoints * 20);
    }
    const sequence = fixture.pictures.length === 2 ? "Before [image] Middle [image] After" : fixture.pictures.length ? "Before [image] After" : "Before After";
    assert.ok(output.text[fixture.story].includes(sequence), JSON.stringify(output.text));
    assert.ok(output.text.body.includes("Body marker"), output.text.body);
    if (fixture.story !== "body") assert.equal(output.text[fixture.story === "header" ? "footer" : "header"], "");
  } finally {await fs.destroy();}
});

for (const story of ["header", "footer"]) for (const failure of ["missing image", "invalid image", "output budget"]) test(`ODT RTF ${story} image failure is atomic: ${failure}`, async () => {
  const entries = readZipArchiveEntries(fixtures.get(`${story}-arial-png.odt`)!);
  if (failure === "missing image") entries.delete("Pictures/picture.png");
  if (failure === "invalid image") entries.set("Pictures/picture.png", new TextEncoder().encode("invalid PNG"));
  const input = createStoredZipArchive(Object.fromEntries(entries)), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
    const run = async () => createSofficeCommand({limits: failure === "output budget" ? {maxOutputBytes: 600} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "output budget") await assert.rejects(run);
    else assert.equal((await run()).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});

for (const cancel of [false, true]) test(`ODT RTF story JPEG uses bounded reads and cancellation (cancel=${cancel})`, async t => {
  const entries = readZipArchiveEntries(fixtures.get("header-arial-jpeg.odt")!);
  const jpeg = entries.get("Pictures/picture.jpeg")!;
  // Legal APP segments force the payload to span several read windows.
  const segment = new Uint8Array(60004); segment.set([255, 239, 234, 98]);
  const large = Buffer.concat([jpeg.subarray(0, 2), segment, segment, jpeg.subarray(2)]);
  entries.set("Pictures/picture.jpeg", large);
  const input = createStoredZipArchive(Object.fromEntries(entries)), previous = Uint8Array.of(1, 2, 3);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const read = PagedStorage.prototype.read;
  let largestRead = 0, cancelled = false;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length);
    const bytes = await read.call(this, position, length);
    if (cancel && bytes[0] === 255 && bytes[1] === 216) {
      cancelled = true; controller.abort(new Error("cancel story JPEG"));
    }
    return bytes;
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", previous);
    let diagnostic = "";
    const run = async () => createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "rtf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (cancel) {
      await assert.rejects(run); assert.ok(cancelled);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    } else {
      assert.equal((await run()).exitCode, 0, diagnostic);
      const output = await inspect(await readFuseFile(fs, "/input.rtf"));
      assert.equal(output.pictures.length, 1);
      assert.equal(output.pictures[0]!.story, "header");
      assert.deepEqual(Buffer.from(output.pictures[0]!.hex, "hex"), large);
    }
    assert.ok(largestRead <= 65536, `largest read: ${largestRead}`);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
