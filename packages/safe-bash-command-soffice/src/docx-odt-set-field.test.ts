import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {docxSetInstruction, DocxBodyFields} from "./docx-body-fields.js";
import references from "./fixtures/docx-odt-set-field/expected.json" with {type: "json"};
import emptySetReferences from "./fixtures/docx-odt-empty-set-field/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const root = parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return {root, nodes, fields: nodes.filter(node => node.name === "text:variable-set"), declarations: nodes.filter(node => node.name === "text:variable-decl"), paragraphs: nodes.filter(node => node.name === "text:p").map(text)};
}
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// DomainMapper_Impl::handleFieldSet creates a hidden string SetExpression;
// txtflde.cxx FIELD_ID_VARIABLE_SET exports its authored content, not its cache.
// FIELD_ID_VARIABLE_GET keeps the named reference and its original body cache.
// Actual DOCX rereads restored SET/REF and the two assignments in source order;
// changing only SET value/formula updated the reference on actual PDF reread.
for (const reference of references) it(`retains hidden string assignments: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-set-field/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, nodes, fields, declarations, paragraphs} = inspect(await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(declarations.map(attributes), reference.declarations);
    assert.deepEqual(fields.map(attributes), reference.assignments);
    const gets = nodes.filter(node => node.name === "text:variable-get");
    assert.deepEqual(gets.map(node => ({attributes: attributes(node), text: text(node)})), reference.references);
    assert.deepEqual(nodes.filter(node => ["text:variable-set", "text:variable-get"].includes(node.name)).map(node => node.name),
      reference.name.startsWith("hidden") ? ["text:variable-set"] : reference.name.startsWith("reference")
        ? ["text:variable-set", "text:variable-get"] : ["text:variable-set", "text:variable-get", "text:variable-set", "text:variable-get"]);
    for (const get of gets) assert.equal(get.children.length, 0);
    for (const field of fields) {assert.equal(text(field), ""); assert.equal(field.children.length, 0);}
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(paragraphs[0], "Field 1:  End.");
    assert.equal(paragraphs.at(-1), "Body page two.");
    if (reference.name.startsWith("reassign")) {
      assert.equal(paragraphs[2], "Field 3:  End.");
      assert.ok(paragraphs[1]!.includes("Old customer"));
      assert.ok(paragraphs[3]!.includes("Old customer two"));
    }
  } finally {await fs.destroy();}
});

for (const form of ["simple", "complex"]) it(`omits hidden SET caches from body PDF and TXT (${form})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-set-field/hidden-body-${form}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(txt.exitCode, 0, txt.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeffField 1:  End.\nBody page two.\n"));
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["Field 1: End.", "Body page two."]);
  assert.deepEqual(files.get("/source.docx"), input);
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean, separate = true) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r>${separate ? '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache : ""}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
}
async function convert(body: string) {
  const input = document(body), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return inspect(files.get("/source.odt")!);
}
// Recorded actual LibreOffice WASM 2.7.2: unquoted numeric-looking SET values
// remain strings, and both instruction encodings hide the stale assignment.
for (const [instruction, value] of [
  ["SET Customer Ada", "Ada"],
  ["SET Customer Ada Lovelace", "Ada Lovelace"],
  ["SET Customer 42", "42"],
  ['SET Customer "Ada Lovelace"', "Ada Lovelace"]
] as const)
for (const complex of [false, true]) it(`preserves the recorded string SET result: ${instruction} (${complex})`, async () => {
  const input = document(run("Field 1: ") + field(instruction, run("Old assignment"), complex) + run(" End.")
    + '</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>' + run("Body page two."));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    for (const format of ["odt", "pdf"]) {
      let diagnostic = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "/source.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.equal(diagnostic, "");
      const output = await readFuseFile(fs, `/source.${format}`);
      if (format === "odt") {
        const {fields, declarations, paragraphs} = inspect(output);
        assert.deepEqual(fields.map(attributes), [{"text:name": "Customer", "text:display": "none",
          "text:formula": `ooow:${value}`, "office:value-type": "string", "office:string-value": value}]);
        assert.deepEqual(declarations.map(attributes), [{"text:name": "Customer", "office:value-type": "string"}]);
        assert.deepEqual(fields.map(text), [""]);
        assert.deepEqual(paragraphs, ["Field 1:  End.", "Body page two."]);
      } else {
        const pdf = PdfDocument.load(output);
        assert.deepEqual(Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).extractText().trim()),
          ["Field 1: End.", "Body page two."]);
      }
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    }
  } finally {await fs.destroy();}
});

// Recorded actual LibreOffice WASM 2.7.2 keeps Customer as the SET master,
// the authored REF spelling as variable-get, and Old customer as its cache.
// A name-only edit to Customer makes the recorded field evaluate on reread;
// classification does not imply case-insensitive value lookup.
for (const name of ["Customer", "CUSTOMER", "customer"])
for (const complex of [false, true]) it(`retains recorded ASCII REF identity and cache: ${name} (${complex})`, async () => {
  const input = document(run("Field 1: ") + field('SET Customer "Ada Lovelace"', run("Old assignment"), complex) + run(" End.")
    + '</w:p><w:p>' + run("Field 2: ") + field(`REF ${name}`, run("Old customer"), complex) + run(" End.")
    + '</w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr>' + run("Body page two."));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {nodes, fields, declarations, paragraphs} = inspect(await readFuseFile(fs, "/output/source.odt"));
    assert.deepEqual(declarations.map(attributes), [{"text:name": "Customer", "office:value-type": "string"}]);
    assert.deepEqual(fields.map(attributes), [{"text:name": "Customer", "text:display": "none",
      "text:formula": "ooow:Ada Lovelace", "office:value-type": "string", "office:string-value": "Ada Lovelace"}]);
    assert.deepEqual(fields.map(text), [""]);
    const gets = nodes.filter(node => node.name === "text:variable-get");
    assert.deepEqual(gets.map(attributes), [{"text:name": name}]);
    assert.deepEqual(gets.map(text), ["Old customer"]);
    assert.deepEqual(paragraphs, ["Field 1:  End.", "Field 2: Old customer End.", "Body page two."]);
  } finally {await fs.destroy();}
});

it("keeps unquoted SET strings exact within the existing instruction bound", () => {
  const value = "Ada  Lovelace & <42> 🚀";
  const instruction = `SET Customer ${value}`.padEnd(256);
  assert.deepEqual(docxSetInstruction(instruction), {variable: "Customer", value});
  const fields = new DocxBodyFields();
  fields.marker("begin", 7);
  for (const character of instruction) fields.addInstruction(character);
  fields.marker("separate");
  assert.deepEqual(fields.document, {name: "variable-set", id: 7, fixed: false, variable: "Customer", value});
  assert.equal(fields.suppress, true);
  fields.marker("end");
  for (const invalid of [instruction + " ", 'SET Customer Ada"', 'SET Customer Ada \\* MERGEFORMAT', 'SET Customer Ada \\x', 'SET Customer ']) {
    assert.equal(docxSetInstruction(invalid), undefined, invalid);
    fields.marker("begin");
    for (const character of invalid) fields.addInstruction(character);
    fields.marker("separate");
    assert.equal(fields.document, undefined, invalid);
    assert.equal(fields.suppress, false, invalid);
    fields.marker("end");
  }
});

for (const complex of [false, true]) it(`preserves empty, adjacent and escaped SET values and surrounding styles (${complex})`, async () => {
  const value = '  R&D <Ada> "Lovelace"\t🚀\nNext\r  ';
  const instruction = ` SET Customer "${value.replaceAll('"', '\\"')}" \\* MERGEFORMAT `;
  const {nodes, fields, declarations, paragraphs} = await convert(run("Before ", '<w:b/><w:color w:val="FF0000"/>') + field(instruction, run("old".repeat(6000), "<w:i/>") + field("REF Customer", run("nested cache"), false) + run("cache"), complex) + field('SET Customer ""', "", complex) + run(" After", '<w:i/><w:color w:val="0000FF"/>') + field('SET Other "Last"', "", complex, false));
  assert.equal(paragraphs[0], "Before  After");
  assert.deepEqual(fields.map(node => attr(node, "office:string-value")), [value, "", "Last"]);
  assert.deepEqual(fields.map(node => attr(node, "text:formula")), [`ooow:${value}`, "ooow:", "ooow:Last"]);
  assert.deepEqual(declarations.map(node => attr(node, "text:name")), ["Customer", "Other"]);
  assert.ok(fields.every(node => attr(node, "text:display") === "none" && text(node) === ""));
  for (const [content, property, expected] of [["Before ", "fo:font-weight", "bold"], ["Before ", "fo:color", "#ff0000"], [" After", "fo:font-style", "italic"], [" After", "fo:color", "#0000ff"]]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === content)!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(style.children.find(node => node.name === "style:text-properties")!, property!), expected);
  }
});

for (const complex of [false, true]) it(`retains a paragraph containing only an empty SET (${complex})`, async () => {
  const {fields, declarations, paragraphs} = await convert(field('SET Customer ""', "", complex));
  assert.equal(fields.length, 1);
  assert.equal(declarations.length, 1);
  assert.equal(attr(fields[0]!, "office:string-value"), "");
  assert.deepEqual(paragraphs, [""]);
});

it("keeps malformed, unsupported and oversized SET instructions opaque", async () => {
  const instructions = ['SET', 'SET Customer', 'SET Customer "Unclosed', 'SET Customer "Ada" extra', 'SET Customer "Ada" \\x', 'SET Customer "Ada"'.padEnd(257)];
  const {fields, declarations, paragraphs} = await convert(instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.equal(fields.length, 0);
  assert.equal(declarations.length, 0);
  assert.equal(paragraphs[0], "Cache".repeat(instructions.length * 2));
});

for (const complex of [false, true]) it(`binds REF only after the matching SET, preserving assignment order (${complex})`, async () => {
  const body = field("REF Customer", run("Before assignment"), complex)
    + field("REF customer", run("Before case assignment"), complex)
    + field('SET Customer Ada Lovelace', run("Hidden"), complex)
    + '</w:p><w:p>' + field('REF "Customer"', run("Old customer"), complex)
    + field('SET Other "Other value"', "", complex)
    + field('SET Customer "Grace Hopper"', run("Hidden again"), complex)
    + field("REF Customer \\* MERGEFORMAT", run("Old customer two"), complex)
    + field("REF Other", run("Other cache"), complex)
    + field("REF Customer", run("Adjacent cache"), complex)
    + '<w:bookmarkStart w:id="1" w:name="Bookmark"/>' + run("Bookmark value") + '<w:bookmarkEnd w:id="1"/>'
    + field("REF Bookmark", run("Bookmark cache"), complex)
    + field("REF customer", run("Different case"), complex);
  const {nodes, fields, declarations, paragraphs} = await convert(body);
  const gets = nodes.filter(node => node.name === "text:variable-get");
  assert.deepEqual(gets.map(node => [attr(node, "text:name"), text(node)]), [["Customer", "Old customer"], ["Customer", "Old customer two"], ["Other", "Other cache"], ["Customer", "Adjacent cache"], ["customer", "Different case"]]);
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "office:string-value")]), [["Customer", "Ada Lovelace"], ["Other", "Other value"], ["Customer", "Grace Hopper"]]);
  assert.deepEqual(declarations.map(node => attr(node, "text:name")), ["Customer", "Other"]);
  assert.deepEqual(paragraphs, ["Before assignmentBefore case assignment", "Old customerOld customer twoOther cacheAdjacent cacheBookmark valueBookmark cacheDifferent case"]);
  assert.deepEqual(nodes.filter(node => ["text:bookmark-start", "text:bookmark-end"].includes(node.name)).map(node => [node.name, attr(node, "text:name")]), [["text:bookmark-start", "Bookmark"], ["text:bookmark-end", "Bookmark"]]);
  assert.deepEqual(nodes.filter(node => node.name === "text:bookmark-ref").map(node => [attr(node, "text:ref-name"), text(node)]), [["Customer", "Before assignment"], ["customer", "Before case assignment"], ["Bookmark", "Bookmark cache"]]);
  const input = document(body), files = new Map([["/source.docx", input]]);
  const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(txt.exitCode, 0, txt.stderr);
  assert.deepEqual(files.get("/source.txt"), encode("\ufeff" + paragraphs.join("\n") + "\n"));
});

for (const name of ["Customer", "CUSTOMER"])
for (const complex of [false, true]) it(`streams original REF caches as literal field text with closure styling: ${name} (${complex})`, async () => {
  const cache = '  R&D <old> "customer"\t🚀\nNext\r  ' + "é🚀".repeat(5000);
  const styled = run(cache.slice(0, 15000), '<w:b/><w:color w:val="FF0000"/>') + run(cache.slice(15000), '<w:i/><w:color w:val="0000FF"/>');
  const {nodes, paragraphs} = await convert(run("Before ", '<w:b/><w:color w:val="FF0000"/>')
    + field('SET Customer "Ada Lovelace"', "", complex) + field(`REF ${name}`, styled, complex)
    + field(`REF ${name}`, "", complex) + run(" After", '<w:i/><w:color w:val="0000FF"/>'));
  const gets = nodes.filter(node => node.name === "text:variable-get");
  assert.deepEqual(gets.map(text), [cache, ""]);
  assert.ok(gets.every(node => node.children.length === 0));
  assert.equal(paragraphs[0], "Before " + cache + " After");
  const outer = nodes.find(node => node.children.includes(gets[0]!))!;
  assert.equal(outer.name, "text:span");
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(outer, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:color"), complex ? undefined : "#0000ff");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  for (const [value, property, expected] of [["Before ", "fo:font-weight", "bold"], [" After", "fo:font-style", "italic"]]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === value)!;
    const surrounding = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(surrounding.children.find(node => node.name === "style:text-properties")!, property!), expected);
  }
});

for (const complex of [false, true]) it(`keeps an empty REF paragraph editable (${complex})`, async () => {
  const {nodes, paragraphs} = await convert(field('SET Customer "Ada"', "", complex) + '</w:p><w:p>' + field("REF Customer", "", complex));
  assert.deepEqual(nodes.filter(node => node.name === "text:variable-get").map(attributes), [{"text:name": "Customer"}]);
  assert.deepEqual(paragraphs, ["", ""]);
});

it("does not bind unsupported REF syntax or a name without a valid SET", async () => {
  const instructions = ['REF', 'REF "Customer', 'REF Customer extra', 'REF Customer \\x', 'REF Customer'.padEnd(257), 'REF Missing', 'REF Customers', 'REF Custome'];
  const {nodes, paragraphs} = await convert(field('SET Customer "Ada"', "", false)
    + field('SET Missing', "", false)
    + instructions.map(instruction => field(instruction, run("Cache"), false) + field(instruction, run("Cache"), true)).join(""));
  assert.equal(nodes.filter(node => node.name === "text:variable-get").length, 0);
  assert.equal(paragraphs[0], "Cache".repeat(instructions.length * 2));
});

for (const [fieldName, referenceName, value = "Ada Lovelace"] of [["variable-set", "Customer"], ["variable-get", "Customer"], ["variable-get", "CUSTOMER"], ["variable-set", "Customer", ""]])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit", ...(value === "" ? ["cache failure", "cancel cache"] as const : [])] as const)
it(`keeps ${fieldName} ${referenceName} ${value} export atomic and bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(`SET Customer "${value}"`, run(value ? "Old assignment" : "Saved ".repeat(3000) + "🚀 & <answer>"), true) + field(`REF ${referenceName}`, run("Old customer"), true));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (mode === "cache failure" || mode === "cancel cache") {
      if (decode(bytes).includes("🚀 & <answer>")) {
        reached = true;
        if (mode === "cache failure") throw failure;
        controller.abort(failure);
      }
    } else if (decode(bytes).includes(`<text:${fieldName}`)) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "cache failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

// Recorded actual LibreOffice WASM 2.7.2 (same wrapper as above), including
// actual ODT/PDF reopenings. SetFieldResult adopts the entire saved result only
// when Content is exactly empty; a single authored space remains authoritative.
// Empty-cache exports differ only in optional empty attributes.
for (const reference of emptySetReferences) it(`retains the recorded empty SET value: ${reference.name}`, async () => {
  const body = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-empty-set-field/${reference.name}.xml`, import.meta.url)));
  assert.equal(createHash("sha256").update(body).digest("hex"), reference.documentSHA256);
  // All other package parts are byte-identical in the ten recorded inputs.
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-set-field/hidden-body-simple.docx", import.meta.url))));
  parts.set("word/document.xml", body);
  const input = createStoredZipArchive(Object.fromEntries(parts));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const {nodes, fields, declarations, paragraphs} = inspect(files.get("/source.odt")!);
  assert.deepEqual(fields.map(attributes), [{"text:name": "Alias", "text:display": "none",
    "text:formula": reference.formula, "office:value-type": "string", "office:string-value": reference.value}]);
  assert.deepEqual(fields.map(text), [""]);
  assert.deepEqual(declarations.map(attributes), [{"office:value-type": "string", "text:name": "Alias"}]);
  const gets = nodes.filter(node => node.name === "text:variable-get");
  assert.deepEqual(gets.map(node => [attr(node, "text:name"), text(node)]), [["Alias", reference.reference]]);
  assert.deepEqual(nodes.filter(node => ["text:variable-set", "text:variable-get"].includes(node.name)).map(node => node.name),
    ["text:variable-set", "text:variable-get"]);
  assert.deepEqual(paragraphs, ["Field 3:  End.", `Field 4: ${reference.reference} End.`, "Body page two."]);
});

for (const complex of [false, true]) it(`streams the complete empty SET cache without exposing it (${complex})`, async () => {
  const cache = "a".repeat(16383) + '🚀 & <saved> "answer"\tNext\nLine\r  ';
  const {nodes, fields, paragraphs} = await convert(run("Before ", "<w:b/>")
    + field('SET Alias ""', run(cache.slice(0, 100), '<w:b/><w:color w:val="FF0000"/>')
      + run(cache.slice(100), '<w:i/><w:color w:val="0000FF"/>'), complex)
    + field("REF Alias", run("Saved reference"), complex) + field('SET Other "Authored"', run("Ignored"), complex)
    + field('SET Empty ""', "", complex) + run(" After", "<w:i/>"));
  assert.deepEqual(fields.map(node => attr(node, "office:string-value")), [cache, "Authored", ""]);
  assert.deepEqual(fields.map(node => attr(node, "text:formula")), [`ooow:${cache}`, "ooow:Authored", "ooow:"]);
  assert.ok(fields.every(node => attr(node, "text:display") === "none" && text(node) === "" && node.children.length === 0));
  assert.deepEqual(paragraphs, ["Before Saved reference After"]);
  const outer = nodes.find(node => node.children.includes(fields[0]!))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(outer, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  assert.equal(attr(properties, "fo:color"), complex ? undefined : "#0000ff");
  assert.equal(attr(properties, "fo:font-style"), complex ? "normal" : "italic");
  for (const [value, property, expected] of [["Before ", "fo:font-weight", "bold"], [" After", "fo:font-style", "italic"]]) {
    const span = nodes.find(node => node.name === "text:span" && text(node) === value)!;
    const surrounding = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    assert.equal(attr(surrounding.children.find(node => node.name === "style:text-properties")!, property!), expected);
  }
});

for (const complex of [false, true]) it(`keeps ASK prompts distinct from adjacent empty SET values (${complex})`, async () => {
  const {nodes, fields, paragraphs} = await convert(field('ASK Alias "Prompt"', run("Input answer"), complex)
    + field('SET Alias ""', run("Saved answer"), complex)
    + field('ASK Other "Other prompt"', run("Other answer"), complex)
    + field("REF Alias", run("Saved reference"), complex));
  assert.deepEqual(fields.map(node => [attr(node, "text:name"), attr(node, "office:string-value"), text(node)]), [["Alias", "Saved answer", ""]]);
  assert.deepEqual(nodes.filter(node => node.name === "text:variable-input").map(node =>
    [attr(node, "text:name"), attr(node, "text:description"), attr(node, "office:string-value"), text(node)]),
  [["Alias", '"Prompt"', "Input answer", ""], ["Other", '"Other prompt"', "Other answer", ""]]);
  assert.deepEqual(paragraphs, ["Saved reference"]);
});
