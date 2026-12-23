import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import recorded from "./fixtures/docx-odt-note-distribute/recorded.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function elements(node: XmlElement): XmlElement[] {return [node, ...node.children.flatMap(elements)];}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(value => value.kind === "element" ? text(value) : value.kind === "text" ? value.text : "").join("");
}
function fixture(story: string, mode: string) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-distribute/${story}-${mode}.docx`, import.meta.url)));
}
function inspect(bytes: Uint8Array) {
  // Automatic style names are local to their XML part. Notes use content.xml.
  const nodes = elements(parseXml(decode(readZipArchiveEntries(bytes).get("content.xml"))));
  const style = (node: XmlElement) => nodes.find(s => s.name === "style:style" && attr(s, "style:name") === attr(node, "text:style-name"));
  const note = nodes.find(n => n.name === "text:note")!;
  return {kind: attr(note, "text:note-class"), paragraphs: elements(note).filter(n => n.name === "text:p").map(node => {
    const properties = style(node)?.children.find(n => n.name === "style:paragraph-properties");
    if (text(node) === "Reset") assert.equal(attr(properties, "fo:text-align-last"), undefined);
    if (attr(properties, "fo:text-align") === "justify") assert.equal(attr(properties, "style:justify-single-word"), "false");
    return {text: text(node), alignment: attr(properties, "fo:text-align"),
      last: attr(properties, "fo:text-align-last") ?? "start", single: attr(properties, "style:justify-single-word") ?? "false"};
  })};
}

for (const entry of recorded.cases) it(`preserves recorded ODT ${entry.story} ${entry.mode} alignment and left reset`, async () => {
  const input = fixture(entry.story, entry.mode), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), entry.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt:writer8", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(inspect(await readFuseFile(fs, "/input.odt")), {kind: entry.story, paragraphs: entry.paragraphs});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(input, original);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps distributed note ODT publication atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("footnote", "inherited-distribute"), previous = new TextEncoder().encode("previous ODT");
  const scratch = new Set<Parameters<typeof fs.release>[1]>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "odt", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
