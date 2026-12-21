import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const text = (node: XmlElement, reject = false): string => reject && node.localName === "ins" ? "" : node.localName === "t" ? node.text : node.children.map(n => text(n, reject)).join("");
async function convert(input: Uint8Array, file = false) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}};
    const result = file ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(args), stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), ["input.docx"]);
    const parts = readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
    return parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
  } finally { await fs.destroy(); }
}
function inspect(document: XmlElement) {
  const paragraphs = document.children.find(n => n.localName === "body")!.children.filter(n => n.localName === "p");
  const ids: string[] = [];
  const revisions = paragraphs.flatMap((p, paragraph) => {
    let offset = 0;
    return [...elements(p)].flatMap(n => {
      if (n.localName === "t") offset += n.text.length;
      if (n.localName !== "ins") return [];
      const id = attribute(n, "id")!;
      assert.ok(Number.isSafeInteger(Number(id)) && Number(id) >= 0);
      ids.push(id);
      return [{tag: "ins", paragraph, start: offset, end: offset + text(n).length, text: text(n),
        textTags: [...new Set([...elements(n)].filter(c => c.localName === "t" || c.localName === "delText").map(c => c.localName))],
        author: attribute(n, "author"), date: attribute(n, "date")}];
    });
  });
  assert.equal(new Set(ids).size, ids.length);
  assert.equal([...elements(document)].filter(n => n.localName === "del").length, 0);
  return {paragraphs: {all: paragraphs.map(n => text(n)), accepted: paragraphs.map(n => text(n)), rejected: paragraphs.map(n => text(n, true))}, revisions};
}
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-insertion/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; paragraphs: unknown; revisions: unknown}[];
};
for (const expected of reference.cases) it(`preserves editable inline insertions (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-insertion/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(inspect(await convert(input)), {paragraphs: expected.paragraphs, revisions: expected.revisions});
});

const region = (id: string, author = 'A &amp; B &quot;C&quot;') => `<text:changed-region text:id="${id}"><text:insertion><office:change-info><dc:creator>${author}</dc:creator><dc:date>2020-01-02T04:04:05+01:00</dc:date><text:p>Hidden change description</text:p></office:change-info></text:insertion></text:changed-region>`;
const insertion = (id: string, value: string) => `<text:change-start text:change-id="${id}"/>${value}<text:change-end text:change-id="${id}"/>`;
const inputDocument = (body: string) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office>${body}</office>`)});
it("retains independent unstyled insertion IDs, metadata and literal surrounding spaces through the file API", async () => {
  const input = inputDocument(`<text:tracked-changes>${region("second")}${region("first")}</text:tracked-changes><text:p>A ${insertion("first", "é &amp; X")} B ${insertion("second", "Y")} C</text:p>`);
  assert.deepEqual(inspect(await convert(input, true)), {
    paragraphs: {all: ["A é & X B Y C"], accepted: ["A é & X B Y C"], rejected: ["A  B  C"]},
    revisions: [{start: 2, end: 7, text: "é & X"}, {start: 10, end: 11, text: "Y"}].map(r => ({tag: "ins", paragraph: 0, ...r, textTags: ["t"], author: 'A & B "C"', date: "2020-01-02T03:04:05Z"}))
  });
});
it("keeps styled runs inside one insertion and matches its end by identity", async () => {
  const input = inputDocument('<office:automatic-styles><style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles>' +
    `<text:tracked-changes>${region("a&amp;b")}</text:tracked-changes><text:p>Before ${insertion("a&#38;b", 'M<text:span text:style-name="Strong">ARK</text:span><text:change-end text:change-id="unknown"/>ER')} after.</text:p>`);
  const document = await convert(input);
  const revision = [...elements(document)].find(n => n.localName === "ins")!;
  assert.equal(text(revision), "MARKER");
  const runs = revision.children.filter(n => n.localName === "r");
  assert.equal(text(runs[1]!), "ARK");
  assert.equal([...elements(runs[1]!)].find(n => n.localName === "b") !== undefined, true);
  assert.deepEqual(inspect(document).paragraphs.rejected, ["Before  after."]);
});
it("shares unique revision IDs with adjacent tracked deletions", async () => {
  const deletion = '<text:changed-region text:id="deleted"><text:deletion><text:p>gone</text:p></text:deletion></text:changed-region>';
  const input = inputDocument(`<text:tracked-changes>${region("added")}${deletion}</text:tracked-changes><text:p>${insertion("added", "new")}<text:change text:change-id="deleted"/></text:p>`);
  const document = await convert(input);
  const revisions = [...elements(document)].filter(n => n.localName === "ins" || n.localName === "del");
  assert.deepEqual(revisions.map(n => n.localName), ["ins", "del"]);
  assert.equal(new Set(revisions.map(n => attribute(n, "id"))).size, 2);
  assert.equal(text(revisions[0]!), "new");
  assert.equal([...elements(revisions[1]!)].find(n => n.localName === "delText")!.text, "gone");
});
it("streams insertion authors across storage pages", async () => {
  const author = "é &lt;editor&gt; &amp; ".repeat(1500);
  const input = inputDocument(`<text:tracked-changes>${region("long", author)}</text:tracked-changes><text:p>${insertion("long", "MARKER")}</text:p>`);
  assert.equal(inspect(await convert(input)).revisions[0]!.author, "é <editor> & ".repeat(1500).trimEnd());
});
for (const mode of ["cancel", "output-limit"] as const) it(`keeps source and existing output intact on insertion ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel insertion conversion");
  const input = inputDocument(`<text:tracked-changes>${region("large", "editor ".repeat(5000))}</text:tracked-changes><text:p>${insertion("large", "MARKER")}</text:p>`);
  const previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() {if (mode === "cancel") setTimeout(() => controller.abort(failure), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally { await fs.destroy(); }
});
