import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createDocxInspectionCommandEngine, inspectDocumentNotes } from "../../src/sdk.js";
import { textContext, textFixture, w } from "../engine-fixtures/fixtures/text.js";
import { readPackage } from "../engine-fixtures/assertions.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";

async function fixture() {
  const stories = Object.fromEntries(["footnote", "endnote"].map(kind => [kind + "s", {
    kind: kind + "s",
    xml: `<w:${kind}s xmlns:w="${w}">${[
      `<w:${kind} w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>`,
      `<w:${kind} w:id="0" w:type="continuationSeparator"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`,
      `<w:${kind} w:id="7" w:type="continuationNotice"><w:p/></w:${kind}>`,
      ...[42, 2].map(id => `<w:${kind} w:id="${id}"><w:p><w:r><w:${kind}Ref/><w:t>${kind} text ${id}</w:t></w:r></w:p></w:${kind}>`)
    ].join("")}</w:${kind}s>`
  }]));
  return textFixture(`<w:p>${["endnote", "footnote"].flatMap(kind => [42, 2].map(id => `<w:r><w:${kind}Reference w:id="${id}"/></w:r>`)).join("")}</w:p>`, stories);
}

async function execute(input: Uint8Array, ...args: string[]) {
  const volume = Volume.fromJSON({ "/input.docx": Buffer.from(input), "/stdout": "", "/stderr": "" });
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(value => new TextEncoder().encode(value)), cwd: "/", signal: textContext.signal,
    filesystem: streamingFixture(async function* (path) { yield new Uint8Array(volume.readFileSync(path) as Buffer); }),
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { volume.appendFileSync("/stdout", bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync("/stderr", bytes); } }
  });
  expect(result.exitCode, volume.readFileSync("/stderr", "utf8") as string).toBe(0);
  expect(volume.readFileSync("/input.docx")).toEqual(Buffer.from(input));
  return new Uint8Array(volume.readFileSync("/stdout") as Buffer);
}

const lines = [
  "--kind footnote --note 1 (stored ID 2): footnote text 2",
  "--kind footnote --note 2 (stored ID 42): footnote text 42",
  "--kind endnote --note 1 (stored ID 2): endnote text 2",
  "--kind endnote --note 2 (stored ID 42): endnote text 42"
];

it.each([
  { action: "list", options: [], indices: [0, 1, 2, 3] },
  { action: "list", options: ["--kind", "footnote"], indices: [0, 1] },
  { action: "list", options: ["--kind", "endnote"], indices: [2, 3] },
  { action: "list", options: ["--scope", "footnotes"], indices: [0, 1] },
  { action: "list", options: ["--scope", "endnotes"], indices: [2, 3] },
  { action: "list", options: ["--scope", "all-stories"], indices: [0, 1, 2, 3] },
  { action: "list", options: ["--note", "3"], indices: [2] },
  { action: "list", options: ["--scope", "endnotes", "--note", "2"], indices: [3] },
  { action: "get", options: ["--note", "2"], indices: [1] },
  { action: "get", options: ["--kind", "endnote", "--note", "2"], indices: [3] },
  { action: "get", options: ["--scope", "endnotes", "--note", "1"], indices: [2] },
  { action: "get", options: ["--scope", "all-stories", "--note", "4"], indices: [3] }
])("prints reusable kind-specific selectors for $action $options", async ({ action, options, indices }) => {
  const input = await fixture();
  const output = new TextDecoder().decode(await execute(input, "notes", action, "/input.docx", ...options));
  expect(output).toBe(indices.map(index => lines[index]).join("\n") + "\n");
  const before = await inspectDocumentNotes(input, { operation: "notes.list", options: {} }, textContext);
  for (const line of output.trimEnd().split("\n")) {
    const selector = line.split(" (stored ID ")[0]!.split(" ");
    expect(new TextDecoder().decode(await execute(input, "notes", "get", "/input.docx", ...selector))).toBe(line + "\n");
    const edited = await execute(input, "notes", "set", "/input.docx", ...selector, "--text", "Updated", "--output", "-");
    const after = await inspectDocumentNotes(edited, { operation: "notes.list", options: {} }, textContext);
    expect(after.separators).toEqual(before.separators);
    expect(after.items.map(note => [note.kind, note.id, note.text])).toEqual(before.items.map(note => [
      note.kind, note.id, note.text === line.split("): ")[1] ? "Updated" : note.text
    ]));
    const beforeParts = readPackage(input), afterParts = readPackage(edited);
    for (const [name, bytes] of beforeParts) if (name !== `word/${selector[1]}s.xml`) expect(afterParts.get(name), name).toEqual(bytes);
  }
});

it("keeps JSON, note locations and reference selectors compatible", async () => {
  const input = await fixture();
  const data = await inspectDocumentNotes(input, { operation: "notes.list", options: {} }, textContext);
  expect(JSON.parse(new TextDecoder().decode(await execute(input, "notes", "list", "/input.docx", "--json")))).toEqual({
    version: 1, operation: "notes.list", ok: true, data, affected: 0,
    locations: data.items.map(note => note.location), warnings: [], errors: []
  });
  const note = data.items[3]!;
  for (const location of [note.location, ...note.references]) {
    expect(new TextDecoder().decode(await execute(input, "notes", "get", "/input.docx", "--select", location.token))).toBe(lines[3] + "\n");
    const selected = JSON.parse(new TextDecoder().decode(await execute(input, "notes", "get", "/input.docx", "--select", location.token, "--json")));
    expect(selected.data.items).toEqual([note]);
    expect(selected.locations).toEqual([note.location]);
  }
});
