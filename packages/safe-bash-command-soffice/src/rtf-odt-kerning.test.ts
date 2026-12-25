import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-odt-kerning-cases.json" with {type: "json"};
import controls from "./rtf-odt-kerning-controls.json" with {type: "json"};
import paragraphs from "./rtf-odt-left-cases.json" with {type: "json"};
import aligned from "./rtf-odt-alignment-controls.json" with {type: "json"};
import characters from "./rtf-docx-family-cases.json" with {type: "json"};
import fonts from "./rtf-odt-family-controls.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM ODT exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no live reference tool.
const encode = (value: string) => new TextEncoder().encode(value);
const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array, stylesSHA256 = fonts.rtfDefaultStylesSHA256, pictureInput?: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(new TextDecoder().decode(parts.get("content.xml")), {retainContent: true});
  const styles = new Map([...elements(root)].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const read = (node: XmlElement, properties: Record<string, string> = {}): string[][] => {
    const current = {...properties};
    const style = styles.get(attr(node, "text:style-name"));
    for (const a of style?.children.find(n => n.name === "style:text-properties")?.attributes ?? []) current[a.name] = a.value;
    const character = (text: string) => [text, current["style:letter-kerning"] ?? "unspecified", current["fo:font-family"] ?? "", current["fo:font-size"] ?? "", current["fo:color"] ?? (current["style:use-window-font-color"] === "true" ? "auto" : "")];
    if (node.name === "draw:frame") return [];
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => character(" "));
    if (node.name === "text:tab") return [character("\t")];
    if (node.name === "text:line-break") return [character("\n")];
    return node.content.flatMap(child => child.kind === "element" ? read(child, current) : child.kind === "text" ? [...child.text].map(character) : []);
  };
  if (pictureInput) assert.equal(hash(pictureInput), "beb8a58c4004fb899fef96fae000b272e091430158a92503d143472b65ae4afe");
  assert.deepEqual([...parts.keys()].sort(), ["content.xml", ...Object.keys(fonts.baselineParts), ...(pictureInput ? ["Pictures/image-1.png"] : [])].sort());
  for (const [name, digest] of Object.entries(fonts.baselineParts)) if (!(pictureInput && name === "META-INF/manifest.xml")) assert.equal(hash(parts.get(name)!), name === "styles.xml" ? stylesSHA256 : digest, name);
  return {root, paragraphs: [...elements(root)].filter(n => n.name === "text:p").map(n => read(n))};
}
function unchangedProperties(actual: ReturnType<typeof inspect>, digest: string) {
  const kerning = new Set([...elements(actual.root)].filter(n => n.name === "style:style" && attr(n, "style:family") === "text" && n.children.length === 1 && n.children[0]!.name === "style:text-properties" && n.children[0]!.attributes.length === 1 && attr(n.children[0]!, "style:letter-kerning") !== undefined).map(n => attr(n, "style:name")));
  const escape = (v: string) => v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const canonical = (node: XmlElement): string => {
    if (node.name === "style:style" && kerning.has(attr(node, "style:name"))) return "";
    // Kerning boundaries may split otherwise identical font spans. Coalesce only
    // adjacent spans with the same sole style reference after removing kerning.
    const children: (typeof node.content)[number][] = [], pending = [...node.content];
    while (pending.length) {
      const child = pending.shift()!;
      if (child.kind === "element" && child.name === "text:span" && child.attributes.length === 1 && kerning.has(attr(child, "text:style-name"))) {pending.unshift(...child.content); continue;}
      const previous = children.at(-1);
      if (previous?.kind === "element" && child.kind === "element" && previous.name === "text:span" && child.name === "text:span" && previous.attributes.length === 1 && child.attributes.length === 1 && attr(previous, "text:style-name") !== undefined && attr(previous, "text:style-name") === attr(child, "text:style-name")) {
        children[children.length - 1] = {...previous, content: [...previous.content, ...child.content], children: [...previous.children, ...child.children]};
      } else children.push(child);
    }
    const content = children.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? escape(child.text) : "").join("");
    if (node.name === "text:span" && node.attributes.length === 1 && kerning.has(attr(node, "text:style-name"))) return content;
    return `<${node.name}${node.attributes.map(a => ` ${a.name}="${escape(a.value)}"`).sort().join("")}>${content}</${node.name}>`;
  };
  assert.equal(hash(canonical(actual.root)), digest, "only kerning styles/spans may change; preserve fonts, paragraph properties and normalized content");
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["async", "file"] as const) for (const sample of cases)
it(`preserves recorded ODT automatic kerning: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"), fonts.baselineParts["styles.xml"]);
    assert.deepEqual(actual.paragraphs, sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(c => [c, run.kerning, sample.font, `${sample.size}pt`, "auto"]))));
    assert.ok([...elements(actual.root)].filter(n => n.name === "text:p").every(n => n.attributes.length === 0));
    unchangedProperties(actual, sample.baselineContentSHA256);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const sample of controls)
it(`preserves ODT fonts, paragraph properties and normalization with kerning: ${sample.name}`, async () => {
  const name = sample.name.slice(sample.name.indexOf("-") + 1);
  const prior = aligned.find(c => c.name === name);
  const rtf = sample.name.startsWith("paragraph-") ? paragraphs.find(c => c.name === name)!.rtf : sample.name.startsWith("font-") ? characters.find(c => c.name === name)!.rtf : (prior!.rtf ?? fonts.controls.find(c => c.name === name)!.rtf.replace("\\rtf1", "\\rtf1\\qc")).replace("\\rtf1", "\\rtf1\\li720\\fi360\\ri540");
  const input = encode(rtf), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.odt")!, sample.name === "normalized-whitespace" || sample.name === "normalized-tabs-lines" ? fonts.rtfDefaultTabStylesSHA256 : sample.name.startsWith("paragraph-") ? fonts.baselineParts["styles.xml"] : fonts.rtfDefaultStylesSHA256, sample.name === "normalized-picture" ? input : undefined);
  assert.ok(actual.paragraphs.flat().every(c => c[1] === (sample.name.startsWith("paragraph-list-") ? "false" : "true")));
  // This exact joined PNG paragraph is fully checked in rtf-odt-png.test.ts; retain the original canonicalizer for every other record.
  if (sample.name === "normalized-picture") assert.equal(createHash("sha256").update(input).digest("hex"), "beb8a58c4004fb899fef96fae000b272e091430158a92503d143472b65ae4afe");
  else unchangedProperties(actual, sample.baselineContentSHA256);
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const [name, body, expected] of [
  ["plain resets but pard preserves", String.raw`\kerning0 A\pard B\plain C\par D`, [[["AB", "false"], ["C", "true"]], [["D", "true"]]]],
  ["nested emphasis and repeated text", String.raw`\kerning0 AV{\b\kerning1 AV{\i\kerning0 AV}AV}AV`, [[["AV", "false"], ["AV", "true"], ["AV", "false"], ["AV", "true"], ["AV", "false"]]]],
  ["Unicode and escaping", String.raw`\kerning0 <&\u233?{\kerning1 \u-10179?\u-8704?}\kerning0 \u945?`, [[["<&é", "false"], ["😀", "true"], ["α", "false"]]]],
  ["whitespace boundaries", String.raw`\kerning0 A  {\b\kerning1 B  C}  D\par\plain E\~F`, [[["A\u2006 \u2006 ", "false"], ["B\u2006 \u2006 C", "true"], ["\u2006 \u2006 D", "false"]], [["E\u00a0F", "true"]]]],
  ["empty groups and paragraphs", String.raw`\kerning0 A{\kerning1 }\par\par B\par`, [[["A", "false"]], [], [["B", "false"]]]],
  ["empty document", "", [[]]]
] as const)
it(`preserves scoped ODT kerning for ${name}`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\fs24 ${body}}`), files = new Map([["/input.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/input.odt")!, name === "empty document" ? "338c3a42ec513493d27e334141333a1d8f988a1bead3e69dff3551ea698ac005" : undefined).paragraphs.map(p => p.map(c => c.slice(0, 2))), expected.map(runs => runs.flatMap(([text, kerning]) => [...text].map(c => [c, kerning]))));
  assert.deepEqual(files.get("/input.rtf"), input);
});

for (const name of ["mixed-true-false", "mixed-false-true"])
it(`exposes scoped ODT kerning through the command: ${name}`, async () => {
  const sample = cases.find(c => c.name === name)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(["--convert-to", "odt", "/input.rtf"]), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/input.odt"), fonts.baselineParts["styles.xml"]).paragraphs.map(p => p.map(c => c.slice(0, 2))), sample.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(c => [c, run.kerning]))));
  } finally {await fs.destroy();}
});

for (const name of ["mixed-true-false", "mixed-false-true"]) for (const mode of ["success", "input limit", "output limit", "cancel", "output open"] as const)
it(`bounds kerned ODT I/O and preserves destination on ${mode} (${name})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === name)!.rtf), saved = encode("previous ODT");
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        if (mode === "output open") throw failure;
        if (mode === "cancel") controller.abort(failure);
      }
      const handle = await backing.open(...args); scratch.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {
      assert.ok(args[3].length <= 65536);
      return backing.write!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {assert.fail("unexpected diagnostic");}}
    });
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(backing, "/input.odt"), fonts.baselineParts["styles.xml"]).paragraphs.map(p => p.map(c => c.slice(0, 2))), cases.find(c => c.name === name)!.paragraphs.map(runs => runs.flatMap(run => [...run.text].map(c => [c, run.kerning]))));
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps synchronous ODT rejection atomic", () => {
  const input = encode(cases.find(c => c.name === "false")!.rtf), saved = encode("previous ODT");
  const files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual([...files], [["/input.rtf", input], ["/input.odt", saved]]);
});
