import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import recorded from "./fixtures/rtf-odt-empty-paragraphs.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(xml: string, stylesXml: string) {
  const root = parseXml(xml, {retainContent: true}), nodes = [...elements(root)];
  const styles = new Map([...elements(parseXml(stylesXml)), ...nodes].filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const properties = (name: string | undefined): Record<string, string> => {
    const style = styles.get(name);
    return style ? {...properties(attr(style, "style:parent-style-name")), ...Object.fromEntries((style.children.find(n => n.name === "style:text-properties")?.attributes ?? []).map(a => [a.name, a.value]))} : {};
  };
  const read = (node: XmlElement, inherited: Record<string, string> = {}): {text: string; properties: Record<string, string>}[] => {
    const effective = {...inherited, ...properties(attr(node, "text:style-name"))}, token = (text: string) => ({text, properties: effective});
    if (node.name === "text:tab") return [token("\t")];
    if (node.name === "text:line-break") return [token("\n")];
    if (node.name === "text:s") return Array.from({length: Number(attr(node, "text:c") ?? 1)}, () => token(" "));
    if (node.name === "draw:frame") return [];
    return node.content.flatMap(c => c.kind === "element" ? read(c, effective) : c.kind === "text" ? [...c.text].map(token) : []);
  };
  const paragraphs: {text: string; insideTable: boolean; characters: ReturnType<typeof read>; marker: Record<string, string>; paragraphProperties: XmlElement["attributes"]}[] = [];
  const visit = (node: XmlElement, insideTable = false) => {
    insideTable ||= node.name.startsWith("table:");
    if (node.name === "text:p" || node.name === "text:h") {
      const characters = read(node), style = styles.get(attr(node, "text:style-name"));
      paragraphs.push({text: characters.map(c => c.text).join(""), insideTable, characters, marker: {...properties(attr(node, "text:style-name")), ...properties(attr(node, "loext:marker-style-name"))}, paragraphProperties: style?.children.find(n => n.name === "style:paragraph-properties")?.attributes ?? []});
    }
    for (const child of node.children) visit(child, insideTable);
  };
  visit(nodes.find(n => n.name === "office:text")!);
  return {paragraphs, sections: nodes.filter(n => n.name === "text:section"), fonts: new Map(nodes.filter(n => n.name === "style:font-face").map(n => [attr(n, "style:name"), attr(n, "svg:font-family")]))};
}
const font = (p: Record<string, string>) => ({family: p["fo:font-family"], size: p["fo:font-size"], weight: p["fo:font-weight"] ?? "normal", style: p["fo:font-style"] ?? "normal"});
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of [...recorded.records, ...recorded.markerEmphasis])
it(`retains only qualified real ODT body PARs and marker styles: ${sample.id}`, async () => {
  const input = encode(sample.rtf), path = `/${sample.inputName}`, output = path.slice(0, -4) + ".odt", files = new Map([[path, input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--headless", "--convert-to", "odt", path], files)).exitCode, 0);
  const bytes = files.get(output)!, parts = readZipArchiveEntries(bytes);
  const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml"))), before = inspect(sample.before.xml, sample.before.stylesXml);
  assert.deepEqual(actual.paragraphs.map(({text, insideTable}) => ({text, insideTable})), sample.expectedParagraphs);
  assert.deepEqual(files.get(path), input);
  assert.deepEqual([...parts.keys()].sort(), Object.keys(sample.before.parts).sort());
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml") assert.equal(hash(parts.get(name)!), digest, name);
  const remaining = [...actual.paragraphs];
  for (const edit of sample.insertions) {
    const paragraph = actual.paragraphs[edit.index]!;
    assert.equal(paragraph.insideTable, false);
    assert.equal(paragraph.text, edit.text, "empty, one-SP and two-SP source paragraphs remain distinct");
    assert.deepEqual(font(paragraph.marker), edit.marker, "real PAR marker font, size and emphasis");
    for (const c of paragraph.characters) assert.deepEqual(font(c.properties), edit.marker, "literal SP carries its qualified marker style");
  }
  for (const edit of [...sample.insertions].reverse()) remaining.splice(edit.index, 1);
  // These older outputs predate explicit CTL defaults. Keep the original
  // comparison for every other property and verify the added defaults here.
  for (const paragraph of remaining) for (const properties of [paragraph.marker, ...paragraph.characters.map(c => c.properties)]) {
    if (properties["style:font-name"] !== undefined) {
      assert.ok(actual.fonts.has(properties["style:font-name"]), "physical font reference is declared");
      if (properties["fo:font-family"] !== undefined) assert.equal(actual.fonts.get(properties["style:font-name"]), properties["fo:font-family"], "physical font reference preserves the authored family");
      delete properties["style:font-name"];
    }
    for (const [name, value] of [["style:font-family-complex", "Noto Sans"], ["style:font-size-complex", "12pt"], ["style:font-style-complex", "normal"]]) {
      if (properties[name!] === undefined) continue;
      assert.equal(properties[name!], value);
      delete properties[name!];
    }
  }
  assert.deepEqual(remaining, before.paragraphs, "all prior visible/table paragraphs, styles and properties remain exact");
  assert.equal(actual.sections.length, 0, "paragraph metadata must not introduce section boundaries");
});

// PDF, DOCX and TXT now have their own paragraph regressions. Their old bytes
// recorded here include dropped paragraphs and the missing default TXT signature.
for (const sample of recorded.records) it(`preserves HTML/Markdown bytes for empty-PAR control: ${sample.id}`, async () => {
  for (const expected of sample.nonODT.filter(output => output.format === "html" || output.format === "md")) {
    const input = encode(sample.rtf), path = `/${sample.inputName}`, output = path.slice(0, -4) + "." + expected.format, files = new Map([[path, input], [output, encode("previous output")]]);
    const args = ["--headless", "--convert-to", expected.format, path];
    const result = expected.route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.deepEqual(result, expected.result); assert.equal(hash(files.get(output)!), expected.sha256); assert.deepEqual(files.get(path), input);
  }
});

for (const route of ["command", "file"] as const)
for (const id of ["leading-empty-paragraph-marker-24pt", "leading-space-only-paragraph-marker-arial", "post-row-pard-group-only", "post-pard-explicit-intbl0"])
it(`preserves marker/eligibility through ${route}: ${id}`, async () => {
  const sample = recorded.records.find(c => c.id === id)!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input); const args = ["--convert-to", "odt", "/input.rtf"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/input.odt")), actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
    assert.deepEqual(actual.paragraphs.map(({text, insideTable}) => ({text, insideTable})), sample.expectedParagraphs);
    for (const edit of sample.insertions) assert.deepEqual(font(actual.paragraphs[edit.index]!.marker), edit.marker);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

it("advances explicit intbl0 metadata while retaining source PAR/text events", () => {
  const input = encode(recorded.records.find(c => c.id === "post-pard-explicit-intbl0")!.rtf), steps = rtfTextSteps(input.length), groups: number[] = [], controls: string[] = [];
  let next = steps.next(), text = "", work = 0;
  while (!next.done) {
    assert.ok(++work < 5000); const step = next.value;
    if (step.kind === "read") next = steps.next(input[step.position]);
    else if (step.kind === "group-read") next = steps.next(groups[step.index]);
    else if (step.kind === "color-read") next = steps.next(1);
    else {
      if (step.kind === "group-write") groups[step.index] = step.value;
      if (step.kind === "tab-control") controls.push(step.control);
      if (step.kind === "text") text += step.value;
      next = steps.next();
    }
  }
  assert.deepEqual(controls, ["pard", "intbl", "pard", "intbl", "pard"]);
  assert.equal(text, "A\tB\nAFTER.\nSECOND.\n");
});

it("keeps marker ODT sync rejection atomic", () => {
  const input = encode(recorded.records[0]!.rtf), saved = encode("previous ODT"), files = new Map([["/input.rtf", input], ["/input.odt", saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", "/input.rtf"], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get("/input.rtf"), input); assert.deepEqual(files.get("/input.odt"), saved);
});

for (const mode of ["success", "input limit", "output limit"] as const)
it(`bounds empty marker ODT I/O and preserves destination on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const sample = recorded.records.find(c => c.id === "leading-empty-paragraph-marker-24pt")!, input = encode(sample.rtf), saved = encode("previous ODT");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/input.rtf"], {filesystem: fs, ...sinks, limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0); const parts = readZipArchiveEntries(await readFuseFile(backing, "/input.odt"));
      assert.deepEqual(inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml"))).paragraphs.map(({text, insideTable}) => ({text, insideTable})), sample.expectedParagraphs);
    } else {await assert.rejects(operation, error => error instanceof RangeError); assert.deepEqual(await readFuseFile(backing, "/input.odt"), saved);}
    assert.equal(handles.size, 0); assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await backing.destroy();}
});

for (const sample of recorded.pageIntersections) {
  it(`retains the real 24pt PAR across PAGE: ${sample.id}`, async () => {
    const input = encode(sample.rtf), path = `/${sample.inputName}`, files = new Map([[path, input]]);
    assert.equal(hash(input), sample.inputSHA256);
    assert.equal((await runSofficeCli(["--convert-to", "odt", path], files)).exitCode, 0);
    const parts = readZipArchiveEntries(files.get(path.slice(0, -4) + ".odt")!);
    const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
    assert.deepEqual(actual.paragraphs.map(p => p.text), sample.expectedTexts, "expanded text:s distinguishes SP from empty");
    assert.deepEqual(actual.paragraphs.flatMap((p, index) => p.paragraphProperties.some(a => a.name === "fo:break-before" && a.value === "page") ? [index] : []), sample.expectedBreakIndices);
    const real = actual.paragraphs[sample.realIndex]!;
    assert.equal(real.text, sample.realText);
    const expected = {family: "Times New Roman", size: "24pt", weight: "normal", style: "normal"};
    if (sample.realText === "") assert.deepEqual(font(real.marker), expected, "real empty PAR marker");
    else {assert.equal(real.characters.length, 1); assert.deepEqual(font(real.characters[0]!.properties), expected, "authored SP run");}
    const alpha = actual.paragraphs.at(-1)!;
    assert.equal(alpha.text, "Alpha Beta");
    for (const c of alpha.characters) assert.deepEqual(font(c.properties), {...expected, size: "12pt"});
    for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml") assert.equal(hash(parts.get(name)!), digest, name);
    assert.deepEqual(files.get(path), input);
  });
  it(`preserves PAGE intersection HTML/Markdown bytes: ${sample.id}`, async () => {
    for (const expected of sample.nonODT.filter(output => output.format === "html" || output.format === "md")) {
      const input = encode(sample.rtf), path = `/${sample.inputName}`, output = path.slice(0, -4) + "." + expected.format, files = new Map([[path, input], [output, encode("previous output")]]);
      const args = ["--headless", "--convert-to", expected.format, path];
      const result = expected.route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.deepEqual(result, expected.result); assert.equal(hash(files.get(output)!), expected.sha256); assert.deepEqual(files.get(path), input);
    }
  });
}

it("separately retains the qualified initial PAGE blank's 24pt marker for empty-PAR input", async () => {
  const sample = recorded.pageIntersections.find(s => s.id === "page-before-24pt-empty-par")!;
  const files = new Map([["/input.rtf", encode(sample.rtf)]]);
  assert.equal((await runSofficeCli(["--convert-to", "odt", "/input.rtf"], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get("/input.odt")!);
  const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  assert.equal(actual.paragraphs[0]!.text, "");
  assert.deepEqual(font(actual.paragraphs[0]!.marker), {family: "Times New Roman", size: "24pt", weight: "normal", style: "normal"});
});


it("additive PAGE marker owner: later real PAR sets both 10pt markers", async () => {
  const sample = recorded.markerOwner, input = encode(sample.rtf), path = `/${sample.inputName}`, files = new Map([[path, input]]);
  assert.equal(hash(input), sample.inputSHA256);
  assert.equal((await runSofficeCli(["--convert-to", "odt", path], files)).exitCode, 0);
  const parts = readZipArchiveEntries(files.get(path.slice(0, -4) + ".odt")!);
  const actual = inspect(new TextDecoder().decode(parts.get("content.xml")), new TextDecoder().decode(parts.get("styles.xml")));
  assert.deepEqual(actual.paragraphs.map(p => p.text), sample.expectedTexts);
  assert.deepEqual(actual.paragraphs.flatMap((p, index) => p.paragraphProperties.some(a => a.name === "fo:break-before" && a.value === "page") ? [index] : []), sample.expectedBreakIndices);
  const expected = {family: "Times New Roman", size: "10pt", weight: "normal", style: "normal"};
  assert.deepEqual(actual.paragraphs.slice(0, 2).map(p => font(p.marker)), [expected, expected], "PAGE-time 24pt does not own either marker");
  for (const c of actual.paragraphs[2]!.characters) assert.deepEqual(font(c.properties), {...expected, size: "12pt"});
  for (const [name, digest] of Object.entries(sample.before.parts)) if (name !== "content.xml") assert.equal(hash(parts.get(name)!), digest, name);
  assert.deepEqual(files.get(path), input);
});

it("additive PAGE marker owner: HTML/Markdown bytes and atomic sync rejection", async () => {
  const sample = recorded.markerOwner, input = encode(sample.rtf), path = `/${sample.inputName}`;
  for (const expected of sample.nonODT.filter(output => output.format === "html" || output.format === "md")) {
    const output = path.slice(0, -4) + "." + expected.format, files = new Map([[path, input], [output, encode("previous output")]]);
    const args = ["--headless", "--convert-to", expected.format, path];
    const result = expected.route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.deepEqual(result, expected.result); assert.equal(hash(files.get(output)!), expected.sha256); assert.deepEqual(files.get(path), input);
  }
  const output = path.slice(0, -4) + ".odt", saved = encode("previous ODT"), files = new Map([[path, input], [output, saved]]);
  assert.deepEqual(runSofficeCliSync(["--convert-to", "odt", path], files), {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files.get(path), input); assert.deepEqual(files.get(output), saved);
});
