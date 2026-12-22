import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-odt-default-tabs.json" with {type: "json"};
import {RetainedRtfText} from "./retained-rtf.js";

// Recorded Matbee WASM defaults include first-body settings, unit rounding and
// Writer's empty/invalid fallback. No live reference converter runs in tests.
const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const mode of ["plain", "pdf", "html", "docx"] as const) for (const empty of [false, true])
it(`advances retained RTF past default metadata without changing ${mode} state (${empty ? "empty" : "text"})`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  let checks = 0;
  Object.defineProperty(signal, "throwIfAborted", {value() {
    if (++checks === 10000) throw new Error("retained parser did not advance past metadata");
  }});
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = encode(empty ? String.raw`{\rtf1\deftab1080}` : String.raw`{\rtf1\deftab1080 A{\b B}C}`);
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, source.length, mode === "pdf", mode === "html", mode === "docx");
    let value = "";
    for await (const chunk of text.stream(snapshot)) value += new TextDecoder().decode(chunk);
    assert.equal(value, empty ? "" : "ABC");
    assert.equal(text.defaultTabStop, mode === "docx" ? 36 : undefined);
    const runs = [];
    for await (const style of text.styles(snapshot, 0)) runs.push(style.bold);
    assert.deepEqual(runs, empty ? [] : [false, true, false]);
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
  } finally {await storage.close(); await fs.destroy();}
});

for (const name of ["picture-only1080", "page-only1080"]) for (const mode of ["plain", "pdf", "html", "docx"] as const)
it(`advances retained ${name} RTF past default metadata in ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  let checks = 0;
  Object.defineProperty(signal, "throwIfAborted", {value() {
    if (++checks === 10000) throw new Error("retained parser did not advance past metadata");
  }});
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const sample = recorded.records.find(c => c.name === name)!, source = encode(sample.rtf);
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, source.length, mode === "pdf", mode === "html", mode === "docx");
    assert.equal(snapshot.count, 1);
    if (name === "picture-only1080") {
      const image = await text.image(snapshot, 0);
      assert.ok(image);
      assert.deepEqual([image.width, image.height, image.crop], [12, 12, [0, 0, 0, 0]]);
      assert.equal(hash(await storage.read(image.position, image.size)), "4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5");
    } else assert.equal(await text.pageBreak(snapshot, 0), "always");
    assert.equal(text.defaultTabStop, mode === "docx" ? 36 : undefined);
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
  } finally {await storage.close(); await fs.destroy();}
});

for (const sample of recorded.records) it(`preserves the recorded ODT default tab distance: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const actual = parseXml(new TextDecoder().decode(parts.get("styles.xml")), {retainContent: true});
  const before = parseXml(sample.before.stylesXml, {retainContent: true});
  const office = actual.children.find(n => n.name === "office:styles")!;
  const defaults = office.children.filter(n => n.name === "style:default-style" && n.attributes.some(a => a.name === "style:family" && a.value === "paragraph"));
  assert.equal(defaults.length, 1, "empty and no-TAB packages must retain an editable default too");
  assert.deepEqual(defaults[0]!.attributes.map(a => [a.name, a.value]), [["style:family", "paragraph"]]);
  assert.deepEqual(defaults[0]!.children.map(n => [n.name, n.attributes.map(a => [a.name, a.value])]), [["style:paragraph-properties", [["style:tab-stop-distance", sample.referenceDefault]]]]);
  const stripped = [actual, before].map(root => {
    const styles = root.children.find(n => n.name === "office:styles")!;
    const defaults = styles.children.filter(n => n.name === "style:default-style" && n.attributes.some(a => a.name === "style:family" && a.value === "paragraph"));
    const retained = {...styles, children: styles.children.filter(n => !defaults.includes(n)), content: styles.content.filter(n => n.kind !== "element" || !defaults.includes(n))};
    return {...root, declaration: '<?xml version="1.0" encoding="UTF-8"?>', children: root.children.map(n => n === styles ? retained : n), content: root.content.map(n => n === styles ? retained : n)};
  });
  assert.equal(actual.declaration, '<?xml version="1.0" encoding="UTF-8"?>');
  assert.deepEqual(stripped[0], stripped[1], "only the paragraph default and existing serializer declaration may change");
  // These exact PNG records now own image structure in rtf-odt-png.test.ts.
  const bodyPNG = ["picture-before-late-default", "picture-after-custom-default", "picture-only720", "picture-only1080"].includes(sample.name);
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(sample.before.parts), ...(bodyPNG ? ["Pictures/image-1.png"] : [])].sort());
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "styles.xml" && !(bodyPNG && (name === "content.xml" || name === "META-INF/manifest.xml"))) assert.equal(hash(parts.get(name)!), sample.name === "default-tab-leading-par-late" && name === "content.xml" ? "1d3dc17c832b53754f1c32d6c7cb0a47f33165a2d013d4a29ec23c4cd881af86" : sample.name === "default-tab-paragraph-only" && name === "content.xml" ? "d7112449f3031ffbb0f73cbeafc6b296c8603b076a635c1567983760146d3f71" : sample.name === "odt-tab-empty-real-paragraph-control" && name === "content.xml" ? "f8c73051530d6a7082769accf6b5ee6ee1461e29d2bb6731126bda28df7b2c01" : sample.name === "odt-tab-authored-stop1440-control" && name === "content.xml" ? "7bab94cb8d80fec446668ccfa05efedaaf16edaaf66b01d1dcefe9e1e7d200bb" : sample.name === "default-tab-prebody-group" && name === "content.xml" ? "977b5fae00cb02f855ef35b4c2c458790ea33eb2ce154b08fd23910c272dbcf3" : sample.name === "default-tab-leading-space-late" && name === "content.xml" ? "977b5fae00cb02f855ef35b4c2c458790ea33eb2ce154b08fd23910c272dbcf3" : digest, name);
  if (sample.name === "odt-tab-authored-stop1440-control") assert.equal(hash(files.get("/input.odt")!), "92855cdf264d995452342f81704ec4db6b5f4623e461817799a3110cfefea927", "authored 1in stop changes only the recorded paragraph style");
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const sample of recorded.records) it(`preserves non-ODT bytes with default-tab controls: ${sample.name}`, async () => {
  const input = encode(sample.rtf);
  for (const control of sample.nonOdt) {
    const saved = encode("previous output"), files = new Map([["/input.rtf", input], ["/input." + control.format, saved]]);
    const args = ["--convert-to", control.format, "/input.rtf"];
    const result = control.route === "async" ? await runSofficeCli(args, files) : runSofficeCliSync(args, files);
    assert.deepEqual(result, control.result, control.format + "/" + control.route);
    if (control.sha256) assert.equal(hash(files.get("/input." + control.format)!), control.sha256, control.format + "/" + control.route);
    else assert.deepEqual(files.get("/input." + control.format), saved);
    assert.deepEqual(files.get("/input.rtf"), input);
  }
});

for (const route of ["command", "file"] as const) for (const name of ["default-tab-721", "default-tab-empty"])
it(`exposes the ODT default through ${route}: ${name}`, async () => {
  const sample = recorded.records.find(c => c.name === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt"));
    const root = parseXml(new TextDecoder().decode(parts.get("styles.xml")));
    const paragraph = root.children.find(n => n.name === "office:styles")!.children.find(n => n.name === "style:default-style" && n.attributes.some(a => a.name === "style:family" && a.value === "paragraph"));
    assert.equal(paragraph?.children[0]?.attributes.find(a => a.name === "style:tab-stop-distance")?.value, sample.referenceDefault);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("keeps custom-default sync ODT rejection atomic", () => {
  const input = encode(recorded.records.find(c => c.name === "default-tab-721")!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds custom-default ODT I/O and keeps destination atomic on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = encode(recorded.records.find(c => c.name === "default-tab-721")!.rtf), saved = encode("previous ODT");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {if (mode === "output open") throw failure; if (mode === "cancel") controller.abort(failure);}
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      const parts = readZipArchiveEntries(await readFuseFile(backing, "/input.odt"));
      assert.equal(hash(parts.get("content.xml")!), recorded.records.find(c => c.name === "default-tab-721")!.before.parts["content.xml"]);
    } else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});
