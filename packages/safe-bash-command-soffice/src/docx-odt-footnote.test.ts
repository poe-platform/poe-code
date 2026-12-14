import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const header = new DataView(output.buffer, output.byteOffset);
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  const content = [...elements(parseXml(decode(parts.get("content.xml"))))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  return content;
}

for (const kind of ["footnote", "endnote"] as const) {
const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-${kind}/source.docx`, import.meta.url)));
for (const route of ["async", "file", "command"] as const) it(`preserves the supplied anchored ${kind} in ODT (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), saved = encode("previous"), original = input.slice();
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  if (kind === "endnote") {
    const parts = readZipArchiveEntries(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
    const settings = [...elements(parseXml(decode(parts.get("settings.xml"))))];
    assert.equal(settings.find(node => attr(node, "name") === "ContinuousEndnotes")?.text, "true");
    assert.equal(settings.find(node => attr(node, "name") === "PropLineSpacingShrinksFirstLine")?.text, "true");
    const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
    const defaults = styles.find(node => node.localName === "default-style" && attr(node, "family") === "paragraph")!;
    assert.equal(attr(defaults.children.find(node => node.localName === "text-properties")!, "font-size"), "12pt", "source defaults also size the endnote separator");
    assert.equal(settings.find(node => attr(node, "name") === "AddExternalLeading")?.text, "true");
    const configuration = styles.find(node => node.localName === "notes-configuration" && attr(node, "note-class") === "endnote")!;
    assert.ok(configuration);
    for (const attribute of ["citation-style-name", "citation-body-style-name"]) {
      assert.ok(styles.some(node => attr(node, "name") === attr(configuration, attribute)));
    }
  }
  const notes = content.filter(node => node.localName === "note");
  assert.equal(notes.length, 1);
  const note = notes[0]!;
  assert.equal(attr(note, "note-class"), kind);
  assert.ok(attr(note, "id"));
  assert.deepEqual(note.children.map(node => node.localName), ["note-citation", "note-body"]);
  assert.equal(note.children[0]!.text, kind === "footnote" ? "1" : "i");
  const paragraph = note.children[1]!.children[0]!;
  assert.equal(paragraph.localName, "p");
  const paragraphStyle = content.find(node => attr(node, "name") === attr(paragraph, "style-name"))!;
  assert.equal(attr(paragraphStyle.children[0]!, "line-height"), "115%");
  assert.equal([...elements(paragraph)].map(node => node.text).join(""), `${kind.toUpperCase()}MARKER`);
  assert.equal([...elements(paragraph)].filter(node => node.localName === "s").length, 1);
  const body = content.find(node => node.localName === "text")!;
  assert.equal(body.children.length, 2);
  assert.ok([...elements(body.children[0]!)].includes(note));
  assert.deepEqual(body.children[0]!.children.map(node => node.localName), ["span", "span", "span"]);
  assert.equal(body.children[0]!.children[1]!.children[0], note);
  const anchorStyle = content.find(node => attr(node, "name") === attr(body.children[0]!.children[1]!, "style-name"))!;
  assert.equal(attr(anchorStyle.children[0]!, "font-size"), "12pt", "ODT applies the citation's superscript scaling itself");
  assert.equal(body.children[0]!.children[0]!.text, "Before");
  assert.equal(body.children[0]!.children[2]!.text, "after.");
  assert.equal([...elements(body.children[1]!)].map(node => node.text).join(""), "Secondbodyparagraph.");
});

for (const size of [8, 12, 18]) for (const mode of ["plain", "break", "mixed"] as const) it(`retains the ${size}pt ${kind} paragraph font independently of ${mode} runs`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const family = size === 8 ? "Arial" : size === 12 ? "Times New Roman" : "Courier New";
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:${kind}Reference w:id="7"/></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="276" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="7"><w:p><w:r><w:${kind}Ref/></w:r><w:r>${mode === "mixed" ? '<w:rPr><w:sz w:val="48"/><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr>' : ""}<w:t>First</w:t>${mode === "plain" ? "" : "<w:br/>"}</w:r><w:r>${mode === "mixed" ? '<w:rPr><w:sz w:val="12"/></w:rPr>' : ""}<w:t>Last</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
  });
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.docx", source);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = mode === "plain" ? await runSofficeCli(args, files) : mode === "mixed" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(mode === "plain" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  const content = inspect(mode === "plain" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const note = content.find(node => node.localName === "note")!;
  assert.equal(attr(note, "note-class"), kind);
  assert.equal(note.children[0]!.text, kind === "footnote" ? "1" : "i");
  const paragraph = note.children[1]!.children[0]!;
  const paragraphStyle = content.find(node => attr(node, "name") === attr(paragraph, "style-name"))!;
  const font = paragraphStyle.children.find(node => node.localName === "text-properties");
  assert.ok(font, "the generated note number inherits its paragraph font");
  assert.equal(attr(font, "font-size"), `${size}pt`);
  assert.equal(attr(font, "font-family"), family);
  assert.equal(attr(paragraphStyle.children[0]!, "line-height"), "115%");
  assert.equal([...elements(paragraph)].map(node => node.text).join(""), "FirstLast");
  assert.equal([...elements(paragraph)].filter(node => node.localName === "line-break").length, mode === "plain" ? 0 : 1);
  for (const [text, runSize] of mode === "mixed" ? [["First", 24], ["Last", 6]] as const : [["FirstLast", size]] as const) {
    const span = [...elements(paragraph)].find(node => node.localName === "span" && node.text === text)!;
    const runStyle = content.find(node => attr(node, "name") === attr(span, "style-name"))!;
    assert.equal(attr(runStyle.children[0]!, "font-size"), `${runSize}pt`);
  }
  const anchor = content.find(node => node.children.includes(note))!;
  const anchorStyle = content.find(node => attr(node, "name") === attr(anchor, "style-name"))!;
  assert.equal(attr(anchorStyle.children[0]!, "font-size"), `${size}pt`);
});

it(`keeps distinct notes, wrapped text, authored breaks and styled note paragraphs (${kind})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const phrase = "café &amp; words ".repeat(35);
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Before</w:t><w:${kind}Reference w:id="7"/><w:t>Between</w:t><w:${kind}Reference w:id="4"/><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="4"><w:p><w:r><w:${kind}Ref/><w:t>SECOND</w:t></w:r></w:p></w:${kind}><w:${kind} w:id="7"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve">${phrase}</w:t><w:tab/><w:t>Tab</w:t><w:br/><w:t>Break</w:t></w:r></w:p><w:p/><w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Last paragraph</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!);
  const notes = content.filter(node => node.localName === "note");
  assert.equal(notes.length, 2);
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, 2);
  assert.deepEqual(notes.map(node => node.children[0]!.text), kind === "footnote" ? ["1", "2"] : ["i", "ii"]);
  const paragraphs = notes[0]!.children[1]!.children;
  assert.equal(paragraphs.length, 3);
  assert.equal([...elements(paragraphs[0]!)].map(node => node.text).join(""), "café&words".repeat(35) + "TabBreak");
  assert.equal([...elements(paragraphs[0]!)].filter(node => node.localName === "s").length, 105);
  assert.equal([...elements(paragraphs[0]!)].filter(node => node.localName === "line-break").length, 1);
  assert.equal([...elements(paragraphs[0]!)].filter(node => node.localName === "tab").length, 1);
  assert.equal([...elements(paragraphs[1]!)].map(node => node.text).join(""), "");
  assert.equal([...elements(paragraphs[2]!)].map(node => node.text).join(""), "Lastparagraph");
  assert.equal([...elements(notes[1]!.children[1]!)].map(node => node.text).join(""), "SECOND");
  assert.ok(content.some(node => attr(node, "font-weight") === "bold" && attr(node, "color") === "#123456"));
  assert.ok(content.some(node => attr(node, "font-style") === "italic"));
});

for (const spacing of [
  {label: "auto 100%", line: 240, rule: "auto", property: "line-height", value: "100%"},
  {label: "auto 115%", line: 276, rule: "auto", property: "line-height", value: "115%"},
  {label: "auto 150%", line: 360, rule: "auto", property: "line-height", value: "150%"},
  {label: "auto 200%", line: 480, rule: "auto", property: "line-height", value: "200%"},
  {label: "exact 20pt", line: 400, rule: "exact", property: "line-height", value: "20pt"},
  {label: "at least 20pt", line: 400, rule: "atLeast", property: "line-height-at-least", value: "20pt"},
  {label: "Normal", property: "line-height", value: "150%"},
  {label: "docDefaults", property: "line-height", value: "115%"},
  {label: "unspecified", property: "line-height", value: "normal"}
]) it(`preserves ${kind} paragraph line spacing (${spacing.label})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const defaults = spacing.label === "unspecified" ? "" : '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>';
  const normal = spacing.label === "Normal" ? '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:style>' : "";
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:pPr><w:spacing w:line="300" w:lineRule="auto"/></w:pPr><w:r><w:t>Body</w:t><w:${kind}Reference w:id="7"/></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}">${defaults}${normal}</w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="7"><w:p><w:pPr><w:spacing w:before="80" w:after="120"${spacing.line === undefined ? "" : ` w:line="${spacing.line}" w:lineRule="${spacing.rule}"`}/></w:pPr><w:r><w:${kind}Ref/><w:t>First</w:t><w:br/><w:t>Continuation</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p></w:${kind}></w:${kind}s>`)
  });
  const original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  const content = inspect(files.get("/source.odt")!);
  const note = content.find(node => node.localName === "note")!;
  assert.equal(attr(note, "note-class"), kind);
  assert.ok(attr(note, "id"));
  assert.equal(note.children[0]!.text, kind === "footnote" ? "1" : "i");
  const paragraphs = note.children[1]!.children;
  assert.equal(paragraphs.length, 2);
  assert.deepEqual(paragraphs.map(paragraph => [...elements(paragraph)].map(node => node.text).join("")), ["FirstContinuation", "Second"]);
  assert.equal([...elements(paragraphs[0]!)].filter(node => node.localName === "line-break").length, 1);
  const properties = paragraphs.map(paragraph => content.find(node => attr(node, "name") === attr(paragraph, "style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, spacing.property), spacing.value);
  assert.equal(attr(properties[0]!, spacing.property === "line-height" ? "line-height-at-least" : "line-height"), undefined);
  assert.equal(attr(properties[0]!, "margin-top"), "4pt");
  assert.equal(attr(properties[0]!, "margin-bottom"), "6pt");
  assert.equal(attr(properties[1]!, "line-height"), spacing.label === "Normal" ? "150%" : spacing.label === "unspecified" ? "normal" : "115%");
  assert.equal(attr(properties[1]!, "margin-top"), "0pt");
  assert.equal(attr(properties[1]!, "margin-bottom"), "0pt");
  const body = content.find(node => node.localName === "text")!.children[0]!;
  const bodyProperties = content.find(node => attr(node, "name") === attr(body, "style-name"))!.children[0]!;
  assert.equal(attr(bodyProperties, "line-height"), "125%", "note spacing does not override body spacing");
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds ${kind} ODT I/O and retires storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  // Exceed the retained store's 8 MiB cache without adding layout work.
  const source = mode === "storage" || mode === "success" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "word/padding.bin": new Uint8Array(9 * 1024 * 1024)}) : input;
  await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", saved);
  const handles = new Set<unknown>();
  let created = 0, closed = 0, chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); created++; handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {
      if (handles.delete(args[1])) closed++;
      return target.release(...args);
    };
    if (key === "write" && mode === "storage") return async () => {throw failure;};
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (mode === "publish") throw failure;
      return target.publish!(parent, name, (async function* () {
        for await (const bytes of source) {
          chunks++; assert.ok(bytes.length <= 16384);
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })(), options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(chunks > 0);
    assert.equal(inspect(await readFuseFile(fs, "/source.odt")).filter(node => node.localName === "note").length, 1);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});
}

it("keeps repeated endnote references linked to one body alongside a footnote", async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Before</w:t><w:endnoteReference w:id="4"/><w:t>Between</w:t><w:footnoteReference w:id="4"/><w:t>After</w:t><w:endnoteReference w:id="4"/></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="endnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/><Relationship Id="footnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>'),
    "word/endnotes.xml": encode(`<w:endnotes xmlns:w="${w}"><w:endnote w:id="4"><w:p><w:r><w:endnoteRef/><w:t>ENDNOTE</w:t></w:r></w:p></w:endnote></w:endnotes>`),
    "word/footnotes.xml": encode(`<w:footnotes xmlns:w="${w}"><w:footnote w:id="4"><w:p><w:r><w:footnoteRef/><w:t>FOOTNOTE</w:t></w:r></w:p></w:footnote></w:footnotes>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!);
  const notes = content.filter(node => node.localName === "note");
  assert.deepEqual(notes.map(node => attr(node, "note-class")), ["endnote", "footnote"]);
  assert.equal(new Set(notes.map(node => attr(node, "id"))).size, 2);
  assert.deepEqual(notes.map(node => node.children[0]!.text), ["i", "1"]);
  assert.deepEqual(notes.map(node => [...elements(node.children[1]!)].map(node => node.text).join("")), ["ENDNOTE", "FOOTNOTE"]);
  const references = content.filter(node => node.localName === "note-ref");
  assert.equal(references.length, 1);
  assert.equal(attr(references[0]!, "ref-name"), attr(notes[0]!, "id"));
  assert.equal(references[0]!.text, "i");
  const span = content.find(node => node.children.includes(references[0]!))!;
  const style = content.find(node => attr(node, "name") === attr(span, "style-name"))!;
  assert.equal(attr(style.children[0]!, "text-position"), "super 58%");
  assert.equal(content.find(node => node.localName === "text")!.children.length, 1);
});

for (const before of [false, true]) it(`keeps an endnote page break inside its note body (before=${before})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:endnoteReference w:id="1"/></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes" Target="endnotes.xml"/></Relationships>'),
    "word/endnotes.xml": encode(`<w:endnotes xmlns:w="${w}"><w:endnote w:id="1"><w:p>${before ? "<w:pPr><w:pageBreakBefore/></w:pPr>" : ""}<w:r><w:endnoteRef/>${before ? "" : '<w:t>First</w:t><w:br w:type="page"/>'}<w:t>Last</w:t></w:r></w:p></w:endnote></w:endnotes>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  const xml = decode(readZipArchiveEntries(output).get("content.xml"));
  assert.ok(!xml.includes("\f") && !xml.includes("\v"), "render-only break markers are not XML text");
  const content = inspect(output), body = content.find(node => node.localName === "text")!;
  assert.equal(body.children.length, 1, "no detached endnote paragraphs or page breaks");
  const note = content.find(node => node.localName === "note")!;
  const paragraphs = note.children[1]!.children;
  assert.deepEqual(paragraphs.map(paragraph => [...elements(paragraph)].map(node => node.text).join("")), before ? ["Last"] : ["First", "Last"]);
  const style = content.find(node => attr(node, "name") === attr(paragraphs.at(-1)!, "style-name"))!;
  assert.equal(attr(style.children[0]!, "break-before"), "page");
});
