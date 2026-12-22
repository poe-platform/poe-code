import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPptxCommand } from "../src/index.js";

it("publishes an edited binary PPT through the default command and preserves the input", async () => {
  const original = new Uint8Array(gunzipSync(readFileSync(new URL("../../safe-bash-presentation-engine/src/fixtures/binary-title.ppt.gz", import.meta.url))));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.ppt", original);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const arguments_ = createCommandArguments(["text", "replace", "/source.ppt", "--slide", "1", "--find", "Overview", "--with", "Overview revised", "--first", "--output", "/edited.ppt", "--json"]);
  const result = await createPptxCommand().execute({ command: "pptx", args: arguments_.args, argumentValues: arguments_, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write(bytes) { stdout.push(bytes); } }, stderr: { async write(bytes) { stderr.push(bytes); } }, signal: new AbortController().signal });
  expect(result.exitCode, Buffer.concat(stderr).toString() + Buffer.concat(stdout).toString()).toBe(0);
  expect(JSON.parse(Buffer.concat(stdout).toString())).toMatchObject({ operation: "text.replace", ok: true, affected: 1 });
  const output = Buffer.from(await readFuseFile(fs, "/edited.ppt"));
  expect(output.subarray(0, 8)).toEqual(Buffer.from(original.subarray(0, 8)));
  expect(output.includes(Buffer.from("Overview revised", "utf16le"))).toBe(true);
  expect(output.includes(Buffer.from("LOCK Overview 000073", "utf16le"))).toBe(true);
  expect(Buffer.from(await readFuseFile(fs, "/source.ppt")).equals(original)).toBe(true);
  await fs.destroy();
});
