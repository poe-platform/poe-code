import { Volume } from "memfs";
import { expect, it, onTestFinished } from "vitest";
import { Shell } from "@poe-platform/safe-bash";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxCommands } from "@poe-platform/safe-bash/commands/docx";
import * as api from "../../src/sdk.js";
import { textContext, textFixture, w } from "../../../safe-bash-docx-engine/tests/fixtures/text.js";
for (const strict of [false, true]) for (const kind of ["docx", "dotx"] as const)
for (const noteKind of ["footnote", "endnote"] as const) for (const route of ["sdk", "cli"] as const)
it(`existing comment ID cannot acquire second note anchor; strict=${strict}; kind=${kind}; note=${noteKind}; route=${route}`, async () => {
  const input = await textFixture(`<w:p><w:r><w:${noteKind}Reference w:id="12"/></w:r><w:r><w:${noteKind}Reference w:id="17"/></w:r></w:p>`, {
    notes: { kind: `${noteKind}s`, xml: `<w:${noteKind}s xmlns:w="${w}"><w:${noteKind} w:id="12"><w:p><w:commentRangeStart w:id="23"/><w:r><w:t>Already anchored</w:t></w:r><w:commentRangeEnd w:id="23"/><w:r><w:commentReference w:id="23"/></w:r></w:p></w:${noteKind}><w:${noteKind} w:id="17"><w:p><w:r><w:t>Unselected anchor</w:t></w:r></w:p></w:${noteKind}><!--retained--><?audit exact?></w:${noteKind}s>` },
    comments: { kind: "comments", xml: `<w:comments xmlns:w="${w}"><w:comment w:id="23"><w:p><w:r><w:t>Existing note</w:t></w:r></w:p></w:comment></w:comments>` }
  }, strict, { kind });
  expect((await api.inspectDocumentComments(input, { operation: "comments.list", options: {} }, textContext)).items[0]!.issues).toEqual([]);
  const locations = await api.openDocumentLocations(input, textContext), select = locations.at("paragraph", 2, { scope: noteKind === "footnote" ? "footnotes" : "endnotes" }).token;
  const operations = [
    { operation: "paragraphs.get", arguments: { select }, resultHandle: "paragraph" },
    { operation: "model.text.paragraph.Paragraph.runs.get", receiver: { resultHandle: "paragraph" }, arguments: {}, resultHandle: "runs" },
    { operation: "model.text.run.Run.mark_comment_range.call", receiver: { resultHandle: "runs", index: 0 }, arguments: { lastRun: { resultHandle: "runs", index: 0 }, commentId: 23 } }
  ];
  const memory = Volume.fromJSON({ "/input": Buffer.from(input), "/output": "" });
  if (route === "sdk") {
    await expect(api.executeDocumentBatch(input, { version: 1, operations }, { output: "-" }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes: Uint8Array) { memory.appendFileSync("/output", bytes); } } })).rejects.toMatchObject({ code: "unsupported-edit", operationIndex: 2 });
    expect(memory.statSync("/output").size).toBe(0);
  } else {
    const fs = createMemoryFuseFileSystem(); onTestFinished(() => fs.destroy()); await writeFuseFile(fs, "/input", input); const retained = new TextEncoder().encode("Retained destination"); await writeFuseFile(fs, "/destination", retained); await writeFuseFile(fs, "/operations", new TextEncoder().encode(JSON.stringify({ version: 1, operations })));
    const shell = new Shell({ fs }).use(docxCommands({ engine: api.createDocxInspectionCommandEngine({ limits: textContext.limits }) }));
    try { const result = await shell.exec("docx batch /input --ops-file /operations --output /destination --force --json"); expect(result.exitCode, result.stdout + result.stderr).toBe(1); expect(JSON.parse(result.stdout)).toMatchObject({ affected: 0, errors: [{ code: "unsupported-edit", operationIndex: 2 }] }); expect(await readFuseFile(fs, "/input")).toEqual(input); expect(await readFuseFile(fs, "/destination")).toEqual(retained); } finally { await shell.dispose(); }
  }
  expect(new Uint8Array(memory.readFileSync("/input") as Buffer)).toEqual(input);
});
