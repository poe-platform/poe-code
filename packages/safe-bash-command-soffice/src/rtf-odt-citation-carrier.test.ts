import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfOdtFonts} from "./rtf-odt-fonts.js";
import type {DocBlock} from "./html.js";
import references from "./fixtures/rtf-odt-citation-appearance.json" with {type: "json"};
const encode = (s: string) => new TextEncoder().encode(s), decode = (b: Uint8Array) => new TextDecoder().decode(b);
const attr = (n: XmlElement, key: string) => n.attributes.find(a => a.name === key)?.value;
function* elements(n: XmlElement): Generator<XmlElement> {yield n; for (const c of n.children) yield* elements(c);}

for (const route of ["command", "file"] as const) for (const mode of ["exact limits", "input limit", "output limit", "pre-abort", "cancel parsing", "cancel output open", "output open"] as const)
it(`keeps citation cache limits and cancellation atomic: ${route} ${mode}`, async () => {
  const sample = references.find(c => c.id === "escaped-split-cache-repeated-identity")!, input = encode(sample.rtf), saved = encode("previous ODT"), args = ["--convert-to", "odt", "/input.rtf"];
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


for (const cell of [false, true]) it(`keeps advancing split-cache identities in ${cell ? "cell" : "body"} carriers`, async () => {
  const styles: NonNullable<DocBlock["styles"]> = [], links: string[] = [];
  const value = "AB".repeat(96);
  for (let i = 0; i < 96; i++) {
    const field = {name: "bibliography-mark", id: 7, fixed: false, identifier: "same identity"} as const;
    styles.push({start: i * 2, end: i * 2 + 1, bold: true, italic: false, documentField: field}, {start: i * 2 + 1, end: i * 2 + 2, bold: false, italic: false, documentField: field});
    links.push(`<a data-rtf-citation="true" href="rtf-citation:0:${i * 2}${cell ? ":0:0" : ""}">A<span>B</span></a>`);
  }
  let reads = 0;
  const tracked = new Proxy(styles, {get(target, key, receiver) {if (typeof key === "string" && Number.isInteger(Number(key))) reads++; return Reflect.get(target, key, receiver);}});
  const block: DocBlock = cell ? {kind: "table", rows: [[value]], cellStyles: [[tracked]]} : {kind: "paragraph", text: value, styles: tracked};
  const output = await rtfOdtFonts(encode(cell ? `<table><tr><td>${links.join("")}</td></tr></table>` : `<p>${links.join("")}</p>`), new AbortController().signal, [block]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")!), {retainContent: true}))];
  const fields = nodes.filter(n => n.name === "text:bibliography-mark");
  assert.equal(fields.length, 96, "same numeric ID and identifier never merge distinct field objects");
  for (const field of fields) {assert.equal(attr(field, "text:identifier"), "same identity"); assert.equal(attr(field, "text:title"), "AB");}
  assert.ok(reads <= styles.length * 5, `source metadata reads remain linear: ${reads}`);
});

for (const carrier of ["rtf-citation:00:0", "rtf-citation:0:00", "rtf-citation:0:0:extra", "rtf-citation:-1:0", "rtf-citation:0:2", "rtf-citation:1:0", "rtf-citation:0:0:0:0"])
it(`rejects non-owned citation carrier ${carrier}`, async () => {
  const block: DocBlock = {kind: "paragraph", text: "A", styles: [{start: 0, end: 1, bold: false, italic: false, documentField: {name: "bibliography-mark", id: 1, fixed: false, identifier: "A"}}]};
  await assert.rejects(rtfOdtFonts(encode(`<p><a data-rtf-citation="true" href="${carrier}">A</a></p>`), new AbortController().signal, [block]), {message: "Unsupported RTF ODT citation carrier"});
});

it("retains ordinary links and rejects a cache whose bytes do not belong to its field", async () => {
  const block: DocBlock = {kind: "paragraph", text: "A", styles: [{start: 0, end: 1, bold: false, italic: false, documentField: {name: "bibliography-mark", id: 1, fixed: false, identifier: "A"}}]};
  const output = await rtfOdtFonts(encode('<p><a href="https://example.test/?a=1&amp;b=2">A</a></p>'), new AbortController().signal, [block]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")!), {retainContent: true}))];
  assert.equal(nodes.filter(n => n.name === "text:bibliography-mark").length, 0);
  assert.equal(attr(nodes.find(n => n.name === "text:a")!, "xlink:href"), "https://example.test/?a=1&b=2");
  await assert.rejects(rtfOdtFonts(encode('<p><a data-rtf-citation="true" href="rtf-citation:0:0">B</a></p>'), new AbortController().signal, [block]), {message: "RTF ODT citation cache mismatch"});
});
