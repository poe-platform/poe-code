import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts/io";
import { createPandocCommand } from "./command.js";
import { convertToOutput, readDocument } from "./engine.js";
import { validateDocument } from "safe-bash-docx-engine";

// Exercise the shared engine change before the independently published consumer pin advances.
vi.mock("safe-bash-docx-engine/pandoc-adapter", () => import("../../safe-bash-docx-engine/src/pandoc-adapter.js"));

const input = new Uint8Array(readFileSync(new URL("./fixtures/mammoth-lists/simple-list.docx", import.meta.url)));
const blocks = [{t: "BulletList", c: ["Apple", "Banana"].map(c => [{t: "Para", c: [{t: "Str", c}]}])}];

it("admits the unchanged Word fixture under core-v1", async () => {
  expect(await validateDocument(input, {signal: new AbortController().signal})).toMatchObject({valid: true, profile: "core-v1"});
});

it.each(["json", "markdown", "odt"])("converts Word template-code bullets through the Pandoc CLI to %s", async to => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await writeFuseFile(fs, "/input.docx", input);
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["/input.docx", ...(to === "odt" ? ["-o", "/output.odt"] : ["-t", to])],
    cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout.push(bytes.slice());}}, stderr: {async write(bytes) {stderr.push(bytes.slice());}}
  });
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(stderr).toEqual([]);
  if (to === "json") expect(JSON.parse(Buffer.concat(stdout).toString()).blocks).toEqual(blocks);
  else if (to === "markdown") expect(Buffer.concat(stdout).toString()).toBe("- Apple\n\n- Banana\n");
  else expect((await readDocument({bytes: await readFuseFile(fs, "/output.odt")}, {from: "odt"}, {})).blocks).toEqual([
    {t: "BulletList", c: ["Apple", "Banana"].map(c => [{t: "Plain", c: [{t: "Str", c}]}])}
  ]);
  expect(await readFuseFile(fs, "/input.docx")).toEqual(input);
});

it("preserves list structure and source bytes through retained conversion", async () => {
  const original = input.slice(), chunks: Uint8Array[] = [];
  await convertToOutput([{bytes: input}], {from: "docx", to: "json"}, {
    workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
    output: {async write(bytes) {chunks.push(bytes.slice());}, async close() {}, async abort() {}}
  });
  expect(JSON.parse(Buffer.concat(chunks).toString()).blocks).toEqual(blocks);
  expect(input).toEqual(original);
});
