import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfOdtFonts} from "./rtf-odt-fonts.js";
import type {DocBlock} from "./html.js";
import recorded from "./fixtures/rtf-odt-cell-png.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "draw:frame") return "\ufffc";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
}
function ownership(xml: string) {
  const nodes = [...elements(parseXml(xml, {retainContent: true}))];
  const body = nodes.find(n => n.name === "office:text")!;
  const flow = (node: XmlElement): XmlElement[] => node.children.flatMap(n => n.name === "text:section" ? flow(n) : [n]);
  return {
    cells: nodes.filter(n => n.name === "table:table-cell").map(cell => [...elements(cell)].filter(n => n.name === "text:p").map(text)),
    body: flow(body).filter(n => n.name === "text:p" || n.name === "table:table").map(n => n.name === "table:table" ? "TABLE" : text(n)),
    frames: nodes.filter(n => n.name === "draw:frame")
  };
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const actual = ownership(decode(parts.get("content.xml"))), reference = ownership(recorded.contentXml);
  assert.deepEqual(actual.cells, reference.cells);
  assert.deepEqual(actual.cells, [["Before \ufffc After."], ["RIGHT."]]);
  assert.deepEqual(actual.body, reference.body);
  assert.deepEqual(actual.body, ["TABLE", "RESET."]);
  assert.equal(actual.frames.length, 1);
  const frame = actual.frames[0]!;
  assert.equal(attr(frame, "text:anchor-type"), "as-char");
  // Authored 48x30pt dimensions; reference rounding is a separate concern.
  assert.equal(attr(frame, "svg:width"), `${48 / 72}in`);
  assert.equal(attr(frame, "svg:height"), `${30 / 72}in`);
  const image = frame.children.find(n => n.name === "draw:image")!, path = attr(image, "xlink:href")!;
  const pixels = decodePngImage(parts.get(path)!), expected = decodePngImage(Buffer.from(recorded.pngHex, "hex"));
  assert.equal(pixels.width, 64); assert.equal(pixels.height, 40);
  assert.deepEqual(pixels.data, expected.data);
  assert.equal(hash(pixels.data.filter((_, i) => i % 4 !== 3)), recorded.rgbSHA256);
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  assert.ok(manifest.some(n => attr(n, "manifest:full-path") === path && attr(n, "manifest:media-type") === "image/png"));
}
const input = encode(recorded.rtf), args = ["--headless", "--convert-to", "odt", "/input.rtf"];
assert.equal(hash(input), recorded.inputSHA256);
for (const route of ["async", "command", "file", "sync"] as const) it(`keeps recorded RTF PNG and surrounding text in their ODT cell (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), saved = encode("previous output"), files = new Map([["/input.rtf", input.slice()], ["/input.odt", saved]]);
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "sync" ? runSofficeCliSync(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, route === "sync" ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    if (route === "sync") assert.deepEqual(files.get("/input.odt"), saved);
    else inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
    assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel parsing", "output open"] as const) it(`keeps pictured-cell conversion bounded and atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode), handles = new Set<unknown>();
  const saved = encode("previous output");
  const tracked = {...fs,
    async open(...args: Parameters<typeof fs.open>) {
      if (mode === "output open" && args[1]?.access === "write") throw reason;
      const handle = await fs.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 65536); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 65536); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    let scheduled = false;
    const operation = runSofficeFileCli(args, {filesystem: tracked, signal: controller.signal,
      inputBudget: {check() {if (mode === "cancel parsing" && !scheduled) {scheduled = true; setTimeout(() => controller.abort(reason), 0);}}},
      limits: mode === "input limit" ? {maxInputBytes: 8} : mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    });
    if (mode === "success") {assert.equal((await operation).exitCode, 0); inspect(await readFuseFile(fs, "/input.odt"));}
    else {await assert.rejects(operation, e => mode.endsWith("limit") ? e instanceof RangeError : e === reason); assert.deepEqual(await readFuseFile(fs, "/input.odt"), saved);}
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});

it("keeps separate image identities in different table rows and columns", async () => {
  const start = recorded.rtf.indexOf("{\\pict"), end = recorded.rtf.indexOf("}", start) + 1;
  const picture = recorded.rtf.slice(start, end);
  const first = recorded.rtf.slice(recorded.rtf.indexOf("\\trowd"), recorded.rtf.indexOf("\\row") + 4);
  const second = first.replace("Before " + picture + " After.", "LEFT.").replace("RIGHT.", "Before " + picture + " After.");
  const source = recorded.rtf.replace(first, first + second), files = new Map([["/input.rtf", encode(source)]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/input.odt")!), actual = ownership(decode(parts.get("content.xml")));
  assert.deepEqual(actual.cells, [["Before \ufffc After."], ["RIGHT."], ["LEFT."], ["Before \ufffc After."]]);
  assert.deepEqual(actual.body, ["TABLE", "RESET."]);
  assert.equal(actual.frames.length, 2);
  for (const frame of actual.frames) {
    const image = frame.children.find(n => n.name === "draw:image")!;
    assert.deepEqual(parts.get(attr(image, "xlink:href")!), new Uint8Array(Buffer.from(recorded.pngHex, "hex")));
  }
});

for (const source of ["rtf-image:0:0", "rtf-image:0:0:0", "rtf-image:0:0:0:0:extra", "rtf-image:0:0:00:0", "rtf-image:0:0:0:00", "rtf-image:0:0:-1:0", "rtf-image:0:0:1:0", "rtf-image:0:0:0:1", "rtf-image:0:1:0:0"])
it(`rejects an image outside its owning RTF cell: ${source}`, async () => {
  const bytes = new Uint8Array(Buffer.from(recorded.pngHex, "hex"));
  const styles = [{start: 0, end: 1, bold: false, italic: false, image: {bytes, width: 48, height: 30}}];
  const blocks: DocBlock[] = [{kind: "table", rows: [["\ufffc"]], styles, cellStyles: [[styles]]}];
  await assert.rejects(rtfOdtFonts(encode(`<table><tr><td><img src="${source}"></td></tr></table>`), new AbortController().signal, blocks), {name: "PandocError", message: "Capability failed", code: "E_IO", operation: "write"});
});
