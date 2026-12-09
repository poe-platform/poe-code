import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import type * as compiledTypes from "safe-bash-command-docx/sdk";
import { compiledPublicRuntime } from "../tests/compiled-public-runtime.js";
const api = await compiledPublicRuntime as unknown as typeof compiledTypes;
import type { PropertyValue } from "../../../safe-bash-docx-engine/src/property-values.js";
import { textContext as fixtureContext, textFixture, w } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";


const textContext = { limits: fixtureContext.limits, signal: fixtureContext.signal };

async function transcodeFixture(input: Uint8Array, codec: "utf8" | "utf16le" | "utf16be"): Promise<Uint8Array> {
  const archive = await api.readArchive(input, textContext), memory = Volume.fromJSON({ "/encoded": "" });
  const members = archive.members.map(member => {
    if (codec === "utf8") return member;
    const bytes = Buffer.from("\ufeff" + new TextDecoder().decode(member.bytes), "utf16le");
    if (codec === "utf16be") bytes.swap16();
    return { ...member, bytes: new Uint8Array(bytes) };
  });
  await api.writeArchive({ ...archive, members }, { async write(bytes: Uint8Array) { memory.appendFileSync("/encoded", bytes); } }, { order: "input", compression: "store" }, textContext);
  return new Uint8Array(memory.readFileSync("/encoded") as Buffer);
}

for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const codec of ["utf8", "utf16le", "utf16be"] as const)
for (const operation of ["comments.list", "comments.get", "revisions.list"] as const)
for (const route of ["sdk-batch", "cli", "cli-batch"] as const)
it(`returns the exact closed review ResourceDetails contract; strict=${strict}; kind=${kind}; codec=${codec}; operation=${operation}; route=${route}`, async () => {
  const input = await transcodeFixture(await textFixture('<w:p><w:commentRangeStart w:id="7"/><w:r><w:t>Range</w:t></w:r><w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r></w:p><w:p><w:ins w:id="8" w:author="Reviewer" w:date="2026-03-04T05:06:07Z"><w:r><w:t>Inserted</w:t></w:r></w:ins></w:p>', { comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="7" w:author="Reviewer" w:date="2026-03-04T05:06:07Z"><w:p><w:r><w:t>Note</w:t></w:r></w:p></w:comment></w:comments>` } }, strict, { kind }), codec);
  const memory = Volume.fromJSON({ "/input": Buffer.from(input), "/output": "" }), options = operation === "comments.get" ? { comment: 1 } : {}, batch = { version: 1 as const, operations: [{ operation, arguments: options }] };
  let data: unknown;
  if (route === "sdk-batch") { const result = await api.executeDocumentBatch(input, batch, { dryRun: true }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { memory.appendFileSync("/output", bytes); } } }); data = result.results[0]!.data; }
  else { const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input); const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) })); try { const result = await shell.exec((route === "cli-batch" ? `docx batch /input --ops-json '${JSON.stringify(batch)}' --dry-run` : `docx ${operation.split(".").join(" ")} /input${operation === "comments.get" ? " --comment 1" : ""}`) + " --json"); expect(result.exitCode, result.stdout + result.stderr).toBe(0); const envelope = JSON.parse(result.stdout); data = route === "cli-batch" ? envelope.data.results[0].data : envelope.data; expect(await readFuseFile(fs, "/input")).toEqual(input); } finally { await shell.dispose(); } }
  const records = data as { item?: unknown; items?: unknown[] }, record = operation === "comments.get" ? records.item : records.items?.[0];
  const document = await api.openDocumentLocations(input, textContext);
  const location = (record as { location: compiledTypes.Location }).location;
  expect(document.resolve(location.token)).toEqual(location);
  const details = (record as { details: Record<string, unknown> }).details;
  expect(Object.keys(details).sort()).toEqual(operation.startsWith("comments.") ? ["anchors", "author", "commentId", "initials", "kind", "modern", "timestamp"] : ["author", "kind", "revisionId", "timestamp", "type"]);
  expect(details).toMatchObject(operation.startsWith("comments.") ? { kind: "comments", commentId: 7, author: "Reviewer", timestamp: "2026-03-04T05:06:07Z", initials: null, modern: false } : { kind: "revisions", revisionId: 8, author: "Reviewer", timestamp: "2026-03-04T05:06:07Z", type: "insert" });
  if (operation.startsWith("comments.")) { const anchors = details.anchors as compiledTypes.Location[]; expect(anchors).toHaveLength(1); for (const anchor of anchors) { expect(anchor.value.part).toBe("/word/document.xml"); expect(document.resolve(anchor.token)).toEqual(anchor); } }
  const properties = (record as { properties: PropertyValue[] }).properties;
  expect(properties).toEqual(expect.arrayContaining([{ name: operation.startsWith("comments.") ? "comment_id" : "id", type: operation.startsWith("comments.") ? "integer" : "string", value: operation.startsWith("comments.") ? 7 : "8", writable: false, cached: false }, expect.objectContaining({ name: "author", type: "string", value: "Reviewer" }), expect.objectContaining({ name: "timestamp", type: "date", value: "2026-03-04T05:06:07Z", writable: false, cached: false })]));
  expect(memory.statSync("/output").size).toBe(0); expect(new Uint8Array(memory.readFileSync("/input") as Buffer)).toEqual(input);
});
