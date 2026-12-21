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
function inspect(document: Uint8Array) {
  const root = parseXml(new TextDecoder().decode(document));
  const paragraphs = root.children.find(n => n.localName === "body")!.children.filter(n => n.localName === "p");
  const all: string[] = [], accepted: string[] = [], revisions: {tag: string; attrs: {id: string | undefined; author: string | undefined; date: string | undefined}; paragraph: number; start: number; end: number; text: string; textTags: string[]}[] = [];
  for (const [paragraph, node] of paragraphs.entries()) {
    let text = "", live = "";
    for (const n of elements(node)) {
      if (n.localName === "del") {
        const runs = [...elements(n)].filter(c => c.localName === "delText" || c.localName === "t");
        const deleted = runs.map(c => c.text).join("");
        revisions.push({tag: "del", attrs: {id: attribute(n, "id"), author: attribute(n, "author"), date: attribute(n, "date")}, paragraph, start: text.length, end: text.length + deleted.length, text: deleted, textTags: runs.map(c => c.localName)});
      }
      assert.notEqual(n.localName, "ins");
      if (n.localName === "t" || n.localName === "delText") text += n.text;
      if (n.localName === "t") live += n.text;
    }
    all.push(text); accepted.push(live);
  }
  return {paragraphs: {all, accepted, rejected: all}, revisions};
}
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
    return (await readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"))).get("word/document.xml")!;
  } finally { await fs.destroy(); }
}
const reference = JSON.parse(await readFile(new URL("./fixtures/odt-docx-deletion/reference.json", import.meta.url), "utf8")) as {
  cases: ({id: string; sha256: string} & ReturnType<typeof inspect>)[];
};
for (const expected of reference.cases) it(`retains editable tracked deletions (${expected.id})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-deletion/${expected.id}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  assert.deepEqual(inspect(await convert(input)), {paragraphs: expected.paragraphs, revisions: expected.revisions});
});

const odt = (body: string) => createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office>${body}</office>`)});
const deletion = (id: string, text: string) => `<text:changed-region text:id="${id}"><text:deletion><office:change-info><dc:creator>A &amp; B &quot;C&quot;</dc:creator><dc:date>2020-01-02T04:04:05+01:00</dc:date></office:change-info><text:p>${text}</text:p></text:deletion></text:changed-region>`;
it("resolves arbitrary deletion IDs in anchor order without paragraph styles", async () => {
  const input = odt(`<text:tracked-changes>${deletion("second", "Two")}${deletion("first", "One")}${deletion("unused", "Hidden")}</text:tracked-changes><text:p>A<text:change text:change-id="first"/>B<text:change text:change-id="second"/>C</text:p>`);
  const result = inspect(await convert(input, true));
  assert.deepEqual(result.paragraphs, {all: ["AOneBTwoC"], accepted: ["ABC"], rejected: ["AOneBTwoC"]});
  assert.deepEqual(result.revisions.map(r => ({...r, attrs: {...r.attrs, id: undefined}})), [
    {tag: "del", attrs: {id: undefined, author: 'A & B "C"', date: "2020-01-02T03:04:05Z"}, paragraph: 0, start: 1, end: 4, text: "One", textTags: ["delText"]},
    {tag: "del", attrs: {id: undefined, author: 'A & B "C"', date: "2020-01-02T03:04:05Z"}, paragraph: 0, start: 5, end: 8, text: "Two", textTags: ["delText"]}
  ]);
  assert.equal(new Set(result.revisions.map(r => r.attrs.id)).size, 2);
});

it("keeps explicit spaces and formatting in deleted text across storage pages", async () => {
  const payload = "é &lt;x&gt; &amp; ".repeat(1800);
  const input = odt(`<office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><text:tracked-changes>${deletion("long", `<text:span text:style-name="Bold">${payload}</text:span><text:s text:c="2"/>End`)}</text:tracked-changes><text:p>Before <text:change text:change-id="long"/><text:s/>after</text:p>`);
  const document = await convert(input, true), result = inspect(document);
  assert.deepEqual(result.paragraphs.accepted, ["Before  after"]);
  assert.equal(result.revisions[0]!.text, "é <x> & ".repeat(1800) + "  End");
  const revision = [...elements(parseXml(new TextDecoder().decode(document)))].find(n => n.localName === "del")!;
  assert.ok([...elements(revision.children[0]!)].some(n => n.localName === "b"));
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves source and existing output on deletion ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel deletion conversion");
  const payload = "deleted ".repeat(3000);
  const input = odt(`<text:tracked-changes>${deletion("change", payload)}</text:tracked-changes><text:p>Before<text:change text:change-id="change"/>after</text:p>`);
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
