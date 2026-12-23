import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {gunzipSync} from "node:zlib";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createLibreofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

// Reduced DOCX document/story/media parts from RGB8 raw/LZW TIFF inputs.
// LibreOffice WASM (@matbee/libreoffice-converter 2.7.2) retains these exact
// image bytes as image/tiff, with 48 x 24 pt frames and the recorded story text.
const samples = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/docx-odt-tiff.json.gz", import.meta.url))).toString()) as {
  id: string; story: "body" | "header" | "footer"; input: string;
  text: Record<"body" | "header" | "footer", string[]>;
}[];
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "frame") return "";
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, input: Uint8Array, sample: typeof samples[number]) {
  const entries = readZipArchiveEntries(output), original = readZipArchiveEntries(input);
  const content = [...elements(parseXml(decode(entries.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(entries.get("styles.xml")), {retainContent: true}))];
  const manifest = [...elements(parseXml(decode(entries.get("META-INF/manifest.xml"))))];
  const resources = [...entries.keys()].filter(path => path.startsWith("Pictures/"));
  assert.equal(resources.length, 1);
  for (const kind of ["body", "header", "footer"] as const) {
    const root = kind === "body" ? content.find(node => node.localName === "body") : styles.find(node => node.localName === kind);
    const nodes = root ? [...elements(root)] : [];
    assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), sample.text[kind]);
    const frames = nodes.filter(node => node.localName === "frame");
    assert.equal(frames.length, kind === sample.story ? 1 : 0, `${kind} frame ownership`);
    for (const frame of frames) {
      assert.equal(attr(frame, "width"), "48pt"); assert.equal(attr(frame, "height"), "24pt");
      assert.equal(attr(frame, "anchor-type"), "as-char");
      const image = frame.children.find(node => node.localName === "image")!;
      const href = attr(image, "href")!;
      assert.ok(href.endsWith(".tiff") || href.endsWith(".tif"), href);
      assert.deepEqual(entries.get(href), [...original].find(([path]) => path.startsWith("word/media/"))![1]);
      const entry = manifest.find(node => attr(node, "full-path") === href)!;
      assert.equal(attr(entry, "media-type"), "image/tiff");
    }
  }
}

for (const sample of samples) it(`preserves RGB TIFF in DOCX to ODT through createSofficeCommand: ${sample.id}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = Buffer.from(sample.input, "base64");
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    inspect(await readFuseFile(fs, "/source.odt"), input, sample);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), new Uint8Array(input));
  } finally {await fs.destroy();}
});

it("retains TIFF through the in-memory CLI", async () => {
  const sample = samples[0]!, input = new Uint8Array(Buffer.from(sample.input, "base64")), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt:writer8", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, input, sample);
  assert.deepEqual(input, original);
});

for (const mode of ["file", "alias", "input limit", "output limit", "cancel", "publish"] as const)
it(`keeps TIFF conversion bounded and publication atomic: ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = samples[1]!, input = new Uint8Array(Buffer.from(sample.input, "base64"));
  const previous = new TextEncoder().encode("previous output"), scratch = new Set<unknown>();
  let diagnostic = "";
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancel") controller.abort(failure);
      if (mode === "publish") throw failure;
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", previous);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "alias" ? createLibreofficeCommand().execute({command: "libreoffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io
    }) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}});
    if (mode === "file" || mode === "alias") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), input, sample);
    } else {
      await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), previous);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
