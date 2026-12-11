import { readFileSync } from "node:fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it } from "vitest";
import { extractDocumentText } from "safe-bash-docx-engine/text";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { saveFixture } from "../engine-fixtures/fixtures/save-output.js";
import { textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

const input = new Uint8Array(readFileSync(new URL("../../../safe-bash-docx-engine/tests/fixtures/tracked-moves/track_changes_move.docx", import.meta.url)));

for (const action of ["accept", "reject"]) it(`publishes the complete Pandoc move through revisions ${action}`, async () => {
  const { fs, backing } = await saveFixture();
  await writeFuseFile(backing, "/work/input.docx", input);
  let stderr = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["revisions", action, "/work/input.docx", "--all", "-o", "/work/output.docx"].map(value => new TextEncoder().encode(value)),
    cwd: "/work", signal: textContext.signal, filesystem: fs,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  const text = (await extractDocumentText(await readFuseFile(backing, "/work/output.docx"), textContext)).text;
  expect(text.split("Here is the text to be moved.")).toHaveLength(2);
  expect(text.indexOf("Here is the text to be moved.") < text.indexOf("Here is some more text.")).toBe(action === "accept");
  expect(await readFuseFile(backing, "/work/input.docx")).toEqual(input);
  expect(fs.publish).toHaveBeenCalledOnce();
});

for (const json of [false, true]) it.each(["partial", "malformed"])(`explains a %s move without publication; json=${json}`, async kind => {
  const { fs, backing } = await saveFixture();
  const bytes = kind === "partial" ? input : await textFixture('<w:p><w:moveFromRangeStart w:id="1" w:name="move"/></w:p>');
  await writeFuseFile(backing, "/work/input.docx", bytes);
  let stdout = "", stderr = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["revisions", "accept", "/work/input.docx", ...(kind === "partial" ? ["--revision", "2"] : ["--all"]), "-o", "/work/output.docx", ...(json ? ["--json"] : [])].map(value => new TextEncoder().encode(value)),
    cwd: "/work", signal: textContext.signal, filesystem: fs,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode).toBe(1);
  const guidance = kind === "partial" ? "Select the complete move pair" : "docx validate";
  expect(stderr).toContain(guidance);
  if (json) expect(JSON.parse(stdout).errors[0].message).toContain(guidance);
  expect(fs.publish).not.toHaveBeenCalled();
  expect(await readFuseFile(backing, "/work/input.docx")).toEqual(bytes);
  await expect(statFusePath(backing, "/work/output.docx")).rejects.toMatchObject({ code: "ENOENT" });
});
