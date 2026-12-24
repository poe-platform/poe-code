import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import fixtures from "../tests/office-fixtures.json" with { type: "json" };

// Independently generated with Python zipfile (DEFLATE); no product writer.
async function invoke(args: string[], fixture: keyof typeof fixtures = "complete", sdk = false) {
  const fs = createMemoryFuseFileSystem();
  const bytes = Buffer.from(fixtures[fixture], "base64");
  const file = args.at(-1)!;
  await writeFuseFile(fs, "/" + file, bytes);
  const signal = new AbortController().signal;
  const argv = sdk ? createExiftoolArguments({ files: [file], tags: args.slice(1, -1).map(tag => tag.slice(1)), format: "json" }, { signal }) : createCommandArguments(args);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createExiftoolCommand().execute({
    command: "exiftool", args: argv.args, argumentValues: argv, fs: fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout.push(new Uint8Array(chunk)); } },
    stderr: { async write(chunk) { stderr.push(new Uint8Array(chunk)); } },
  });
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(await readFuseFile(fs, "/" + file), new Uint8Array(bytes));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), [file]);
  return Buffer.concat(stdout).toString();
}

for (const extension of ["xlsx", "docx", "pptx"]) {
  test(`${extension} lists and selects core and application metadata`, async () => {
    const file = `props.${extension}`;
    const expected = {
      Title: "Q3 Budget", Creator: "Jane Doe", Subject: "Planning", Description: "Quarterly budget",
      Keywords: "budget, q3", Category: "Reports", LastModifiedBy: "John Roe", RevisionNumber: 3,
      ContentStatus: "Final", ContentType: "Budget", Identifier: "urn:budget:3", Language: "en-US", Version: 1,
      CreateDate: "2026:01:02 03:04:05Z", ModifyDate: "2026:02:03 04:05:06Z", LastPrinted: "2026:02:04 04:05:06Z",
      Application: "Microsoft Excel", Software: "Microsoft Excel", AppVersion: 16, Company: "Acme & Co",
      Manager: "Alice", Template: "Normal", Pages: 2, PageCount: 2, Words: 42,
      TitlesOfParts: ["Summary", "Q3 & Q4"], HeadingPairs: ["Worksheets", 2],
    };
    const [listing] = JSON.parse(await invoke(["-j", file]));
    for (const [tag, value] of Object.entries(expected)) assert.deepEqual(listing[tag], value, tag);
    for (const sdk of [false, true]) {
      assert.deepEqual(JSON.parse(await invoke(["-j", ...Object.keys(expected).map(tag => "-" + tag), file], "complete", sdk)), [{ SourceFile: file, ...expected }]);
    }
    assert.equal(await invoke(["-s3", "-Title", "-Keywords", "-Category", "-LastModifiedBy", file]), "Q3 Budget\nbudget, q3\nReports\nJohn Roe\n");
    assert.equal(await invoke(["-s3", "-TitlesOfParts", "-HeadingPairs", file]), "Summary, Q3 & Q4\nWorksheets, 2\n");
  });
}

test("absent Office tags are omitted without discarding the requested title", async () => {
  assert.equal(await invoke(["-s3", "-Title", "-Keywords", "-Category", "-LastModifiedBy", "-Company", "-TitlesOfParts", "props.xlsx"], "missing"), "Q3 Budget\n");
  assert.deepEqual(JSON.parse(await invoke(["-j", "-Title", "-Category", "props.xlsx"], "missing")), [{ SourceFile: "props.xlsx", Title: "Q3 Budget" }]);
});

test("Office XML decodes entities and CDATA with arbitrary namespace prefixes before JSON scalar serialization", async () => {
  const [listing] = JSON.parse(await invoke(["-j", "props.xlsx"], "escaped"));
  assert.equal(listing.Title, "Q3 <Budget>");
  assert.equal(listing.Keywords, "Q3 & <budget>");
  assert.equal(listing.Category, 1984);
  assert.equal(listing.LastModifiedBy, true);
  assert.equal(listing.Company, false);
});

for (const extension of ["odt", "epub"] as const) {
  test(`${extension} retains existing document XML extraction`, async () => {
    assert.deepEqual(JSON.parse(await invoke(["-j", "-Title", "-Creator", "-Author", `book.${extension}`], extension)),
      [{ SourceFile: `book.${extension}`, Title: "A & B", Creator: "Jane Doe", Author: "Jane Doe" }]);
  });
}
