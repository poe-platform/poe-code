import { expect, it } from "vitest";
import { Volume } from "memfs";
import * as docx from "../../src/sdk.js";
import { streamingFixture } from "../fixtures/streaming-filesystem.js";
import { streamVolume } from "../engine-fixtures/fixtures/stream-volume.js";
import { paragraph, run, table, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
async function command(bytes: Uint8Array, args: string[]) {
  const volume = Volume.fromJSON({ "/work/input.docx": Buffer.from(bytes), "/stdout": "", "/stderr": "" });
  const result = await docx.createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: args.map(a => encoder.encode(a)), cwd: "/work", signal: textContext.signal,
    filesystem: streamingFixture(path => streamVolume(volume, path)), stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { volume.appendFileSync("/stdout", bytes); } },
    stderr: { async write(bytes) { volume.appendFileSync("/stderr", bytes); } }
  });
  expect(volume.readFileSync("/work/input.docx")).toEqual(Buffer.from(bytes));
  return { ...result, stdout: new Uint8Array(volume.readFileSync("/stdout") as Buffer), stderr: volume.readFileSync("/stderr", "utf8").toString() };
}
async function range(bytes: Uint8Array, selectors: string[], start: string, end: string) {
  const result = await command(bytes, ["text", "range", "input.docx", ...selectors, "--start", start, "--end", end]);
  expect(result.exitCode, result.stderr).toBe(0);
  return decoder.decode(result.stdout).trim();
}

it("creates a bookmark over Alpha across runs after a non-BMP scalar using only command output", async () => {
  const bytes = await textFixture(table([`<w:p>${run("🌊 Al")}${run("pha")}</w:p>`]));
  const token = await range(bytes, ["--table", "1", "--cell", "A1", "--paragraph", "1"], "2", "7");
  const selected = await command(bytes, ["text", "get", "input.docx", "--select", token, "--json"]);
  expect(JSON.parse(decoder.decode(selected.stdout)).data.text).toBe("Alpha");
  const add = await command(bytes, ["bookmarks", "add", "input.docx", "--select", token, "--name", "release_point", "--output", "-"]);
  expect(add.exitCode, add.stderr).toBe(0);
  const list = await command(add.stdout, ["bookmarks", "list", "input.docx", "--table", "1", "--cell", "A1", "--json"]);
  expect(JSON.parse(decoder.decode(list.stdout)).data.items).toEqual([expect.objectContaining({ name: "release_point", issues: [] })]);
  const staleEdit = await command(add.stdout, ["bookmarks", "add", "input.docx", "--select", token, "--name", "again", "--output", "unused.docx", "--json"]);
  expect(JSON.parse(decoder.decode(staleEdit.stdout))).toMatchObject({ ok: false, errors: [{ code: "stale-selection" }] });
  const staleOwner = await command(add.stdout, ["text", "range", "input.docx", "--select", token, "--start", "2", "--end", "7", "--json"]);
  expect(JSON.parse(decoder.decode(staleOwner.stdout))).toMatchObject({ ok: false, errors: [{ code: "stale-selection" }] });
});

it("creates a comment on a whole-run word and preserves run-boundary restrictions", async () => {
  const bytes = await textFixture(`<w:p>${run("🌊 ")}${run("proposal")}${run(" accepted")}</w:p>`);
  const token = await range(bytes, ["--paragraph", "1"], "2", "10");
  const args = ["comments", "add", "input.docx", "--select", token, "--text", "Review this", "--author", "Reviewer", "--timestamp", "2026-12-11T00:00:00Z", "--output", "-"];
  const add = await command(bytes, args);
  expect(add.exitCode, add.stderr).toBe(0);
  const list = await command(add.stdout, ["comments", "list", "input.docx", "--json"]);
  expect(JSON.parse(decoder.decode(list.stdout))).toMatchObject({ data: { items: [expect.objectContaining({ text: "Review this" })] } });
  const partial = await range(bytes, ["--paragraph", "1"], "3", "10");
  args[4] = partial;
  const rejected = await command(bytes, args);
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stderr).toContain("boundar");
});

it("returns the standard JSON envelope and supports run selectors and fresh owner tokens", async () => {
  const bytes = await textFixture(`<w:p>${run("🌊 Alpha")}</w:p>`);
  const result = await command(bytes, ["text", "range", "input.docx", "--paragraph", "1", "--run", "1", "--start", "2", "--end", "7", "--json"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const envelope = JSON.parse(decoder.decode(result.stdout));
  expect(envelope).toMatchObject({ version: 1, operation: "text.range", ok: true, affected: 0, warnings: [], errors: [],
    data: { location: { kind: "run", value: { range: { start: 2, end: 7 } } } } });
  expect(envelope.locations).toEqual([envelope.data.location]);
  expect(await docx.createDocumentTextRange(bytes, textContext, { paragraph: 1, run: 1, start: 2, end: 7 })).toEqual(envelope.data.location);
  const inspect = await command(bytes, ["paragraphs", "get", "input.docx", "--paragraph", "1", "--json"]);
  const owner = JSON.parse(decoder.decode(inspect.stdout)).data.item.location.token;
  const token = await range(bytes, ["--select", owner], "2", "7");
  expect((await docx.openDocumentLocations(bytes, textContext)).resolve(token).value.range).toEqual({ start: 2, end: 7 });
});

it.each([
  ["0", "99", "missing-selection"], ["5", "2", "usage"], ["-1", "2", "usage"], ["0.5", "2", "usage"], ["0", "9007199254740992", "usage"]
])("rejects invalid offsets %s..%s", async (start, end, code) => {
  const result = await command(await textFixture(paragraph("Alpha")), ["text", "range", "input.docx", "--paragraph", "1", "--start", start, "--end", end, "--json"]);
  expect(result.exitCode).not.toBe(0);
  expect(JSON.parse(decoder.decode(result.stdout))).toMatchObject({ ok: false, affected: 0, locations: [], errors: [{ code }] });
});

it("rejects missing owners and ranges across structural barriers", async () => {
  const bytes = await textFixture(`<w:p>${run("A")}<w:hyperlink w:anchor="target">${run("BC")}</w:hyperlink>${run("D")}</w:p>`);
  for (const selectors of [[], ["--paragraph", "9"], ["--paragraph", "1"]]) {
    const result = await command(bytes, ["text", "range", "input.docx", ...selectors, "--start", "0", "--end", "4", "--json"]);
    expect(result.exitCode).not.toBe(0);
    expect(JSON.parse(decoder.decode(result.stdout))).toMatchObject({ ok: false, errors: [{ code: selectors.length ? "missing-selection" : "usage" }] });
  }
});

it("discovers range creation as a read and gives runnable bookmark/comment shell examples", async () => {
  const bytes = await textFixture(paragraph("Alpha"));
  const schema = await command(bytes, ["schema", "text", "range"]);
  expect(schema.exitCode, schema.stderr).toBe(0);
  expect(JSON.parse(decoder.decode(schema.stdout))).toMatchObject({ data: { operations: [{ id: "text.range", support: "read", input: { properties: { start: { type: "integer", minimum: 0 }, end: { type: "integer", minimum: 0 } } } }] } });
  const help = await command(bytes, ["help", "text", "range"]);
  expect(decoder.decode(help.stdout)).toContain("half-open Unicode scalar");
  for (const resource of ["bookmarks", "comments"]) {
    const result = await command(bytes, ["help", resource, "add"]);
    const text = decoder.decode(result.stdout);
    expect(text).toContain("$(docx text range");
    expect(text).toContain(`docx ${resource} add`);
    expect(text).not.toContain("document.range(");
  }
  const root = await command(bytes, ["help", "--json"]);
  expect(JSON.parse(decoder.decode(root.stdout)).data.paths).toEqual(expect.arrayContaining([expect.objectContaining({ path: ["text", "range"] })]));
});
