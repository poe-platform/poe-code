import { writeFuseFile, readFuseFile, readFuseDirectory } from '@poe-code/safe-fs/core';
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli, readZipArchiveEntries } from "./index.js";

for (const text of [String.raw`{\rtf1 Heading\par Text with <xml> & \'e9.}`, "{\\rtf1 " + "a & <b> ".repeat(140000) + "\\par end}"])
it("exports retained RTF paragraphs as independently readable DOCX parts", async () => {
  const fs = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode(text);
  await writeFuseFile(fs, "/input.rtf", bytes);
  const files = new Map([["/input.rtf", bytes]]), args = ["--convert-to", "docx", "/input.rtf"];
  const expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.deepEqual({ ...result, stdout, stderr }, expected);
  assert.deepEqual(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")), readZipArchiveEntries(files.get("/input.docx")!));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
