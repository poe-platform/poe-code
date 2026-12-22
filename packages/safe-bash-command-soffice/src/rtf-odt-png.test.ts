import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {decodePngImage} from "@poe-code/image-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfOdtFonts} from "./rtf-odt-fonts.js";
import type {DocBlock} from "./html.js";
import recorded from "./fixtures/rtf-odt-png.json" with {type: "json"};

const encode = (s: string) => new TextEncoder().encode(s), decode = (b: Uint8Array) => new TextDecoder().decode(b);
const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const attr = (n: XmlElement | undefined, key: string) => n?.attributes.find(a => a.name === key)?.value;
function* elements(n: XmlElement): Generator<XmlElement> {yield n; for (const child of n.children) yield* elements(child);}
function inspect(xml: string, stylesXml: string) {
  const root = parseXml(xml, {retainContent: true}), all = [...elements(parseXml(stylesXml, {retainContent: true})), ...elements(root)];
  const styles = new Map(all.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const properties = (style: XmlElement | undefined): Record<string, string> => ({
    ...(style && attr(style, "style:parent-style-name") ? properties(styles.get(attr(style, "style:parent-style-name"))) : {}),
    ...Object.fromEntries((style?.children.find(n => n.name === "style:text-properties")?.attributes ?? []).map(a => [a.name, a.value]))
  });
  const defaults = properties(all.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"));
  const read = (n: XmlElement, inherited = defaults): {text: string; properties: Record<string, string>}[] => {
    const p = {...inherited, ...properties(styles.get(attr(n, "text:style-name")))}, token = (s: string) => [...s].map(text => ({text, properties: p}));
    if (n.name === "draw:frame") return token("\ufffc");
    if (n.name === "text:s") return token(" ".repeat(Number(attr(n, "text:c") ?? 1)));
    if (n.name === "text:tab") return token("\t");
    if (n.name === "text:line-break") return token("\n");
    return n.content.flatMap(c => c.kind === "element" ? read(c, p) : c.kind === "text" ? token(c.text) : []);
  };
  const body = [...elements(root)].find(n => n.name === "office:text")!, nodes = [...elements(body)];
  return {nodes, paragraphs: nodes.filter(n => n.name === "text:p").map(n => read(n)), frames: nodes.filter(n => n.name === "draw:frame"), styles};
}

for (const sample of recorded.records) it(`preserves recorded body PNG ownership and raw text: ${sample.name}`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const actual = inspect(decode(parts.get("content.xml")!), decode(parts.get("styles.xml")!));
  const before = inspect(sample.before.xml, sample.before.stylesXml), reference = inspect(sample.reference.xml, sample.reference.stylesXml);
  assert.equal(actual.frames.length, sample.pngs.length);
  const breakStyles = new Set([...actual.styles].filter(([, style]) => style.children.length === 1 && style.children[0]!.name === "style:paragraph-properties" && style.children[0]!.attributes.length === 1 && attr(style.children[0], "fo:break-before") === "page").map(([name]) => name));
  const breaks = (document: ReturnType<typeof inspect>) => document.nodes.filter(n => n.name === "text:p").map(n =>
    document.styles.get(attr(n, "text:style-name"))?.children.some(p => attr(p, "fo:break-before") === "page") ?? false);
  assert.deepEqual(breaks(actual), breaks(reference), "page breaks retain image paragraph ownership");
  assert.deepEqual(new Map([...actual.styles].filter(([name]) => !breakStyles.has(name))), before.styles, "all non-break paragraph, tab, text and other style definitions remain exact");
  assert.deepEqual(actual.nodes.filter(n => n.name === "text:p").map(n => Object.fromEntries(n.attributes.filter(a => a.name !== "text:style-name" || !breakStyles.has(a.value)).map(a => [a.name, a.value]))), sample.expectedParagraphAttributes);
  assert.deepEqual(actual.paragraphs.map(p => p.map(c => c.text).join("")), sample.expectedParagraphs);
  assert.deepEqual(reference.paragraphs.map(p => p.map(c => c.text).join("")), sample.reference.paragraphs);
  if (!sample.residual) assert.deepEqual(sample.expectedParagraphs, sample.reference.paragraphs);
  for (const [i, frame] of actual.frames.entries()) {
    const image = frame.children.find(n => n.name === "draw:image")!, bytes = parts.get(attr(image, "xlink:href")!)!, source = sample.pngs[i]!;
    assert.deepEqual(bytes, new Uint8Array(Buffer.from(source.hex, "hex")), "exact original resource bytes in authored order");
    const decoded = decodePngImage(bytes), ref = decodePngImage(Buffer.from(sample.reference.frames[i]!.resourceHex, "hex"));
    assert.equal(decoded.width, ref.width); assert.equal(decoded.height, ref.height); assert.deepEqual(decoded.data, ref.data);
    assert.equal(attr(frame, "text:anchor-type"), "as-char");
    // Existing authored-twip sizing, not reference rounding (e.g. 0.6665in).
    assert.equal(attr(frame, "svg:width"), `${source.widthTwips / 1440}in`);
    assert.equal(attr(frame, "svg:height"), `${source.heightTwips / 1440}in`);
  }
  const chars = actual.paragraphs.flat().filter(c => c.text !== "\ufffc");
  for (const index of sample.restoredSpaceIndices) {
    assert.equal(chars[index]!.text, " ", "exact authored SP restored by removing picture flush");
    const actual = chars[index]!.properties, ref = reference.paragraphs.flat().filter(c => c.text !== "\ufffc")[index]!.properties;
    assert.equal(actual["fo:font-family"], ref["style:font-name"]);
    for (const key of ["fo:font-size", "fo:color", "style:letter-kerning"]) assert.equal(actual[key], ref[key], `restored SP ${key}`);
  }
  assert.deepEqual(chars.filter((_, i) => !sample.restoredSpaceIndices.some(index => index === i)), before.paragraphs.flat(), "all existing nonimage characters and full effective text properties remain exact");
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml" && name !== "META-INF/manifest.xml") assert.equal(hash(parts.get(name)!), digest, name);
  const resourceNames = [...new Set(actual.frames.map(f => attr(f.children.find(n => n.name === "draw:image"), "xlink:href")!))];
  assert.deepEqual([...parts.keys()].sort(), [...Object.keys(sample.before.parts), ...resourceNames].sort());
  const manifest = parseXml(decode(parts.get("META-INF/manifest.xml")!)), oldManifest = parseXml(sample.before.manifestXml);
  assert.deepEqual(manifest.attributes, oldManifest.attributes);
  const additions = manifest.children.filter(n => resourceNames.includes(attr(n, "manifest:full-path")!));
  assert.deepEqual(additions.map(n => Object.fromEntries(n.attributes.map(a => [a.name, a.value]))), resourceNames.map(name => ({"manifest:full-path": name, "manifest:media-type": "image/png"})));
  assert.deepEqual(manifest.children.filter(n => !additions.includes(n)), oldManifest.children);
  assert.deepEqual(files.get("/input.rtf"), input);
  assert.equal(hash(files.get("/input.rtf")!), sample.inputSHA256);
});

const cellParagraphs: Record<string, string[]> = {
  "rtf-editable-pictures-odt-cell": ["Before \ufffc After.", "RIGHT.", "RESET."],
  "rtf-editable-pictures-docx-cell": ["Before \ufffc After.", "RIGHT.", "RESET."],
  "rtf-picture-png-html-cell": ["Before \ufffc After"],
  "rtf-picture-png-cell-before": ["Before \ufffc"],
  "rtf-picture-png-cell-after": ["\ufffc After"],
  "rtf-picture-png-cell-only": ["\ufffc"],
  "png-body-before-table-png": ["\ufffc", "Before \ufffc After.", "RIGHT.", "RESET."],
  "png-body-after-table-png": ["Before \ufffc After.", "RIGHT.", "RESET.\ufffc"]
};
for (const sample of recorded.controls) for (const route of ["async", "file", "command", "sync"] as const)
it(`preserves PNG exclusions and atomic route status: ${sample.name} ${route}`, async () => {
  const input = encode(sample.rtf), saved = encode("previous ODT"), args = ["--convert-to", "odt", "/input.rtf"], before = sample.before.find(r => r.route === route)!;
  assert.equal(hash(input), sample.inputSHA256);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input], ["/input.odt", saved]]); let stderr = "", stdout = "";
  const sinks = {stdout: {async write(b: Uint8Array) {stdout += decode(b);}}, stderr: {async write(b: Uint8Array) {stderr += decode(b);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.odt", saved);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "sync" ? runSofficeCliSync(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.deepEqual(result, before.result);
    if (route === "file" || route === "command") {assert.equal(stderr, before.stderr); assert.equal(stdout, before.stdout);}
    const output = route === "async" || route === "sync" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt");
    if (cellParagraphs[sample.name] && result.exitCode === 0) {
      const parts = readZipArchiveEntries(output), actual = inspect(decode(parts.get("content.xml")!), decode(parts.get("styles.xml")!));
      assert.deepEqual(actual.paragraphs.map(p => p.map(c => c.text).join("")), cellParagraphs[sample.name]);
      const cells = actual.nodes.filter(n => n.name === "table:table-cell");
      assert.equal([...elements(cells[0]!)].filter(n => n.name === "draw:frame").length, 1);
      for (const cell of cells.slice(1)) assert.equal([...elements(cell)].filter(n => n.name === "draw:frame").length, 0);
      assert.equal(actual.frames.length, sample.name.startsWith("png-body-") ? 2 : 1);
      for (const frame of actual.frames) {
        assert.equal(attr(frame, "text:anchor-type"), "as-char");
        const image = frame.children.find(n => n.name === "draw:image")!, bytes = parts.get(attr(image, "xlink:href")!)!;
        assert.ok(sample.rtf.includes(Buffer.from(bytes).toString("hex")), "exact authored PNG resource");
      }
    } else if (sample.name !== "png-body-plus-jpeg" || result.exitCode !== 0) assert.equal(hash(output), sample.name === "rtf-picture-jpeg-pdf-paragraph" && result.exitCode === 0 ? "7e2f0420b7a424ae4f46dd7f05952886099f02c1a994b74c265386c5670f7ea8" : before.sha256, "no-target outputs and rejected destinations are byte-exact");
    else {
      const parts = readZipArchiveEntries(output), actual = inspect(decode(parts.get("content.xml")!), decode(parts.get("styles.xml")!));
      assert.equal(actual.frames.length, 1, "only eligible ordinary body PNG admitted in mixed input");
      const mixed = sample.mixed;
      assert.ok(mixed.baseline && mixed.eligiblePNG && mixed.expectedParagraphs && mixed.restoredSpaceIndices);
      const old = inspect(mixed.baseline.xml, mixed.baseline.stylesXml);
      assert.deepEqual(actual.styles, old.styles);
      assert.deepEqual(actual.paragraphs.map(p => p.map(c => c.text).join("")), mixed.expectedParagraphs);
      const frame = actual.frames[0]!, image = frame.children.find(n => n.name === "draw:image")!;
      assert.equal(hash(parts.get(attr(image, "xlink:href")!)!), mixed.eligiblePNG.sha256);
      const paragraphs = actual.nodes.filter(n => n.name === "text:p");
      assert.ok([...elements(paragraphs[mixed.imageParagraph!]!)].includes(frame));
      assert.ok(!actual.nodes.filter(n => n.name === "table:table" || n.name === "style:header" || n.name === "style:footer").some(n => [...elements(n)].includes(frame)));
      const chars = actual.paragraphs.flat().filter(c => c.text !== "\ufffc");
      for (const index of mixed.restoredSpaceIndices) {
        assert.equal(chars[index]!.text, " ");
        assert.deepEqual(chars[index]!.properties, old.paragraphs[0]!.at(-1)!.properties, "restored SP keeps its exact donor run properties");
      }
      assert.deepEqual(chars.filter((_, i) => !mixed.restoredSpaceIndices!.some(index => index === i)), old.paragraphs.flat());
      for (const [name, digest] of Object.entries(mixed.baseline.parts)) if (name !== "content.xml" && name !== "META-INF/manifest.xml") assert.equal(hash(parts.get(name)!), digest, name);
    }
    assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["command", "file"] as const) it(`exposes repeated PNG ownership through ${route}`, async () => {
  const sample = recorded.records.find(c => c.name === "png-distinct-one-paragraph")!, input = encode(sample.rtf), args = ["--convert-to", "odt", "/input.rtf"], files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const sinks = {stdout: {async write() {}}, stderr: {async write(b: Uint8Array) {assert.fail(decode(b));}}};
  try {
    assert.equal((await runSofficeCli(args, files)).exitCode, 0); await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0); assert.deepEqual(await readFuseFile(fs, "/input.odt"), files.get("/input.odt"));
  } finally {await fs.destroy();}
});

for (const route of ["command", "file"] as const) for (const mode of ["exact limits", "input limit", "output limit", "pre-abort", "cancel parsing", "cancel output open", "output open"] as const)
it(`keeps repeated PNG limits and cancellation atomic: ${route} ${mode}`, async () => {
  const sample = recorded.records.find(c => c.name === "png-distinct-one-paragraph")!, input = encode(sample.rtf), saved = encode("previous ODT"), args = ["--convert-to", "odt", "/input.rtf"];
  const successful = new Map([["/input.rtf", input]]), successfulResult = await runSofficeCli(args, successful); assert.equal(successfulResult.exitCode, 0);
  const output = successful.get("/input.odt")!, backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode), handles = new Set<unknown>();
  let publishes = 0, outputOpens = 0, scheduled = false;
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {outputOpens++; if (mode === "output open") throw reason; if (mode === "cancel output open") controller.abort(reason);}
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {publishes++; return backing.publish!(...args);}
  };
  const inputBudget = {maxBytes: input.length, check() {if (mode === "cancel parsing" && !scheduled) {scheduled = true; setTimeout(() => controller.abort(reason), 0);}}};
  // Existing command accounting includes the conversion notice and package.
  const limits = {maxInputBytes: input.length - (mode === "input limit" ? 1 : 0), maxOutputBytes: output.length + encode(successfulResult.stdout).length - (mode === "output limit" ? 1 : 0)};
  const sinks = {stdout: {async write() {}}, stderr: {async write(b: Uint8Array) {assert.fail(decode(b));}}};
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    if (mode === "pre-abort") controller.abort(reason);
    const operation = route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, inputBudget, limits, ...sinks}) : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, inputBudget, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    if (mode === "exact limits") {
      assert.equal((await operation).exitCode, 0); assert.deepEqual(await readFuseFile(backing, "/input.odt"), output);
      assert.equal(publishes, 0, "buffered ODT uses writeFuseFile, not retained publish");
    } else {
      await assert.rejects(async () => operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError && error.message === (mode === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded") : error === reason);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
      assert.equal(publishes, 0);
      if (mode === "cancel parsing") {assert.equal(scheduled, true); assert.equal(outputOpens, 0);}
    }
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

// Exercise the private resolver's canonical identity and paragraph ownership.
// These are capability checks, not a claim of a native finite resource quota.
for (const source of ["rtf-image:00:0", "rtf-image:0:00", "rtf-image:0:0:extra", "rtf-image:-1:0", "rtf-image:0:1", "rtf-image:1:0", "data:image/png;base64,AAAA"])
it(`rejects non-owned PNG resource identity ${source}`, async () => {
  const bytes = new Uint8Array(Buffer.from(recorded.records[0]!.pngs[0]!.hex, "hex"));
  const styles = [{start: 0, end: 1, bold: false, italic: false, image: {bytes, width: 48, height: 30}}];
  const blocks: DocBlock[] = [{kind: "paragraph", text: "\ufffc", styles}, {kind: "table", rows: [["\ufffc"]], styles}];
  await assert.rejects(rtfOdtFonts(encode(`<p><img src="${source}"></p>`), new AbortController().signal, blocks), {name: "PandocError", message: "Capability failed", code: "E_IO", operation: "write"});
  assert.equal(hash(bytes), recorded.records[0]!.pngs[0]!.sha256);
});
