import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts/io";
import { createDocxCommand } from "../../src/index.js";
import * as docx from "../../src/sdk.js";
import { run, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";

it.each(["fields", "toc", "captions"])("describes the accepted cached-result flag for %s set", family => {
  const help = docx.getDocxDiscovery(docx.parseDocxArguments(["help", family, "set"].map(s => new TextEncoder().encode(s))))!.human;
  expect(help).toContain("Never execute field instructions or recalculate pagination.");
  expect(help).toContain("Set preserves omitted flags and existing contents.");
  expect(help).toContain("nested outer cache replacement rejects.");
  if (family === "fields") {
    expect(help).toContain("--result replaces only the selected field cache");
    expect(help).not.toContain("--text");
  } else {
    expect(help).toContain("--text replaces only the selected TOC/SEQ cache");
    expect(help).not.toContain("--result");
  }
});

it.each(["fields", "toc", "captions"])("keeps set-only cache guidance out of %s add help", family => {
  const help = docx.getDocxDiscovery(docx.parseDocxArguments(["help", family, "add"].map(s => new TextEncoder().encode(s))))!.human;
  expect(help).not.toContain("replaces only the selected");
});

it("runs the fields set help example and rejects --text without publishing", async () => {
  const input = await textFixture(`<w:p>${run("Figure ")}<w:fldSimple w:instr=" SEQ Figure " w:dirty="false">${run("1")}</w:fldSimple>${run(" remains cached")}</w:p>`);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const command = createDocxCommand();
    const execute = async (args: string[]) => {
      let stdout = "", stderr = "";
      const result = await command.execute({ command: "docx", args, fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: textContext.signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
      return { ...result, stdout, stderr };
    };
    const help = await execute(["help", "fields", "set"]);
    expect(help.exitCode, help.stderr).toBe(0);
    const example = help.stdout.split("\n").map(line => line.trim()).find(line => line.startsWith("docx fields set input.docx"));
    expect(example).toBe("docx fields set input.docx --field 1 --result 2 -o updated.docx");
    const validation = await execute(["validate", "/input.docx"]);
    expect(validation.exitCode, validation.stderr).toBe(0);
    expect(validation.stdout).toContain("valid within core-v1");
    const rejected = await execute(["fields", "set", "input.docx", "--field", "1", "--text", "2", "-o", "wrong.docx"]);
    expect(rejected.exitCode).toBe(2);
    expect(rejected.stderr).toContain("Unknown or inapplicable document option.");
    await expect(readFuseFile(fs, "/wrong.docx")).rejects.toMatchObject({ code: "ENOENT" });
    const updated = await execute(example!.split(" ").slice(1));
    expect(updated.exitCode, updated.stderr).toBe(0);
    expect(updated.stderr).toBe("");
    expect(await readFuseFile(fs, "/input.docx")).toEqual(input);
    const before = await docx.readDocumentArchive(input, textContext);
    const after = await docx.readDocumentArchive(await readFuseFile(fs, "/updated.docx"), textContext);
    expect(after.members.map(member => member.name)).toEqual(before.members.map(member => member.name));
    for (const member of before.members) {
      const actual = after.members.find(candidate => candidate.name === member.name)!.bytes;
      if (member.name === "word/document.xml") {
        expect(new TextDecoder().decode(actual)).toBe(new TextDecoder().decode(member.bytes).replace("<w:t>1</w:t>", "<w:t>2</w:t>"));
      } else expect(actual).toEqual(member.bytes);
    }
  } finally {
    await fs.destroy();
  }
});
