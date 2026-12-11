import * as fuse from "@poe-code/safe-fs/core";
import { SelectionError } from "safe-bash-docx-engine/location-token";
import { UnsupportedEditError } from "safe-bash-docx-engine/xml-write";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { afterEach, expect, it, vi } from "vitest";
import * as removal from "safe-bash-docx-engine/removal";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { saveFixture } from "../engine-fixtures/fixtures/save-output.js";
import { paragraph, run, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

afterEach(() => vi.restoreAllMocks());

async function command(input: Uint8Array, json: boolean, paragraphNumber = "2") {
  const { fs, backing } = await saveFixture();
  await writeFuseFile(backing, "/work/input.docx", input);
  let stdout = "", stderr = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["paragraphs", "remove", "/work/input.docx", "--paragraph", paragraphNumber, "-o", "/work/rejected.docx", ...(json ? ["--json"] : [])].map(value => new TextEncoder().encode(value)),
    cwd: "/work", signal: textContext.signal, filesystem: fs,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  expect(await readFuseFile(backing, "/work/input.docx")).toEqual(input);
  expect(fs.publish).not.toHaveBeenCalled();
  await expect(statFusePath(backing, "/work/rejected.docx")).rejects.toMatchObject({ code: "ENOENT" });
  if (!json) expect(stdout).toBe("");
  return { ...result, stdout, stderr };
}

const refusals = [
  {
    name: "collapsed bookmark",
    body: paragraph("Keep") + `<w:p><w:bookmarkStart w:id="0" w:name="PrivateBookmark"/><w:bookmarkEnd w:id="0"/>${run("Remove")}</w:p>`,
    reason: "Affected bookmarks, comments and permission ranges require their explicit resource operations.",
    guidance: ["docx bookmarks list", "docx bookmarks remove", "docx comments remove"]
  },
  {
    name: "tracked revision",
    body: paragraph("Keep") + `<w:p><w:ins w:id="0" w:author="PrivateAuthor">${run("PrivateRevision")}</w:ins></w:p>`,
    reason: "Removal cannot discard or cross fields or review history.",
    guidance: ["docx help paragraphs remove"]
  },
  {
    name: "crossing bookmark boundary",
    body: `<w:p><w:bookmarkStart w:id="0" w:name="PrivateBookmark"/>${run("Keep")}</w:p>` + paragraph("Remove") + `<w:p><w:bookmarkEnd w:id="0"/>${run("Keep")}</w:p>`,
    reason: "Removal crosses an annotation or field boundary.",
    guidance: ["docx help paragraphs remove"]
  }
];

for (const json of [false, true]) {
  it.each(refusals)("explains $name without publishing output (json=" + json + ")", async ({ body, reason, guidance }) => {
    const result = await command(await textFixture(body), json);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("unsupported-edit");
    expect(result.stderr).toContain("paragraphs.remove");
    expect(result.stderr).toContain(reason);
    for (const path of guidance) expect(result.stderr).toContain(path);
    expect(result.stderr + result.stdout).not.toContain("Private");
    if (json) {
      const envelope = JSON.parse(result.stdout);
      expect(envelope).toMatchObject({ operation: "paragraphs.remove", ok: false, data: null, affected: 0, locations: [], errors: [{ code: "unsupported-edit", message: expect.stringContaining(reason) }] });
      expect(result.stderr).toBe(`docx: ${envelope.errors[0].message}\n`);
    }
  });

  it("explains a missing selection (json=" + json + ")", async () => {
    const result = await command(await textFixture(paragraph("Keep")), json, "99");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("The selection has no valid target.");
    expect(result.stderr).toContain("docx help paragraphs remove");
    if (json) expect(JSON.parse(result.stdout)).toMatchObject({ errors: [{ code: "missing-selection", message: expect.stringContaining("The selection has no valid target.") }] });
  });

  it.each([undefined, "unsupported-edit", "missing-selection", "usage", "EACCES"])("sanitizes unexpected errors with code %s (json=" + json + ")", async code => {
    vi.spyOn(removal, "removeDocumentContent").mockRejectedValue(Object.assign(new Error("PrivateSecret at /private/credentials"), code ? { code } : {}));
    const result = await command(await textFixture(paragraph("Keep") + paragraph("Remove")), json);
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr + result.stdout).not.toContain("PrivateSecret");
    expect(result.stderr + result.stdout).not.toContain("/private/credentials");
    expect(result.stderr).toContain("Document operation failed:");
  });
}

for (const json of [false, true]) {
  it.each(["stale-selection", "ambiguous-selection"] as const)("retains recovery guidance for %s (json=" + json + ")", async code => {
    const error = new SelectionError(code, ["PrivateCandidate"]);
    vi.spyOn(removal, "removeDocumentContent").mockRejectedValue(error);
    const result = await command(await textFixture(paragraph("Keep") + paragraph("Remove")), json);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(error.message);
    expect(result.stderr).toContain(code === "stale-selection" ? "select a fresh location" : "choose an unambiguous owner");
    expect(result.stderr + result.stdout).not.toContain("PrivateCandidate");
    if (json) expect(JSON.parse(result.stdout)).toMatchObject({ errors: [{ code, message: expect.stringContaining(error.message) }] });
  });

  it("sanitizes filesystem failures even when they use a refusal type (json=" + json + ")", async () => {
    const input = await textFixture(paragraph("Keep") + paragraph("Remove"));
    vi.spyOn(fuse, "readFuseFileStream").mockImplementation(() => { throw new UnsupportedEditError("PrivateSecret at /private/credentials"); });
    const result = await command(input, json);
    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain("Unable to read the declared document input.");
    expect(result.stderr + result.stdout).not.toContain("PrivateSecret");
    expect(result.stderr + result.stdout).not.toContain("/private/credentials");
    if (json) expect(JSON.parse(result.stdout)).toMatchObject({ errors: [{ code: "source-failure" }] });
  });
}
