import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { runSofficeFileCli } from "./index.js";

const source = await readFile(new URL("./fixtures/docx-rtf-header-story.docx", import.meta.url));
const decoder = new TextDecoder();

it("retains the default header as an editable story with its font, size and page offset", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], { stdout: {async write() {}}, stderr: {async write() {}}, filesystem: fs });
  assert.equal(result.exitCode, 0);
  const rtf = decoder.decode(await readFuseFile(fs, "/input.rtf"));
  const start = rtf.indexOf("{\\header ");
  assert.ok(start >= 0, "missing default header destination");
  let end = start + 1, depth = 1;
  for (; depth; end++) {
    assert.ok(end < rtf.length, "unclosed header destination");
    if (rtf[end] === "\\") end++;
    else if (rtf[end] === "{") depth++;
    else if (rtf[end] === "}") depth--;
  }
  const header = rtf.slice(start, end);
  assert.ok(header.includes("HEADER marker"));
  assert.ok(!header.includes("BODY marker"));
  const properties = header.slice(0, header.indexOf(" HEADER marker")).split("\\");
  for (const property of ["f1", "fs24"]) assert.ok(properties.includes(property), header);
  assert.ok(rtf.includes("{\\f1\\fnil Arial;}"));
  assert.ok(rtf.includes("\\headery720"));
  let body = "";
  for await (const bytes of renderRtf(toByteSource(rtf.slice(0, start) + rtf.slice(end)), {format: "text", signal: new AbortController().signal})) body += decoder.decode(bytes);
  assert.equal(body.trim(), "BODY marker");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(source));
});

it("keeps source and existing destination intact when header output exceeds the budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  await writeFuseFile(fs, "/input.rtf", new TextEncoder().encode("saved"));
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {stdout: {async write() {}}, stderr: {async write() {}}, filesystem: fs, limits: {maxOutputBytes: 1}});
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(source));
  assert.equal(decoder.decode(await readFuseFile(fs, "/input.rtf")), "saved");
});
