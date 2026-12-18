import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createJoinCommand, type JoinCommandsOptions } from "./index.js";

async function run(command: ReturnType<typeof createJoinCommand>, left: string, right = left, args: string[] = []) {
 const fs = createMemoryFuseFileSystem();
 await writeFuseFile(fs, "/left", new TextEncoder().encode(left));
 await writeFuseFile(fs, "/right", new TextEncoder().encode(right));
 const values = createCommandArguments([...args, "/left", "/right"]);
 let stdout = "", stderr = "";
 const result = await command.execute({
  command: "join", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
  stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
 });
 return { ...result, stdout, stderr };
}

test("wide repeated fields allocate a bounded number of one-byte views", async () => {
 const subarray = Uint8Array.prototype.subarray;
 let views = 0;
 Uint8Array.prototype.subarray = function (start, end) {
  if (start !== undefined && end !== undefined && end - start === 1) views++;
  return subarray.call(this, start, end);
 };
 try {
 const fields = Array<string>(4096).fill("a");
 const result = await run(createJoinCommand(), fields.join(" ") + "\n");
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(result.stdout, Array<string>(8191).fill("a").join(" ") + "\n");
 assert.equal(result.stderr, "");
 assert.ok(views < 1024, `allocated ${views} one-byte views`);
 } finally { Uint8Array.prototype.subarray = subarray; }
});

for (const delimiter of [" ", "|", "界"]) {
 test(`wide rows preserve repeated, empty and multibyte fields with ${delimiter}`, async () => {
  const command = createJoinCommand();
  for (const value of ["a", "b"]) {
   const tail = [...Array<string>(260).fill(value), "é", "z", ...(delimiter === " " ? [] : ["", value, ""])];
   const left = ["k", ...tail].join(delimiter) + "\n";
   const right = ["k", ...tail.toReversed()].join(delimiter) + "\n";
   const result = await run(command, left, right, delimiter === " " ? [] : ["-t", delimiter]);
   assert.equal(result.exitCode, 0, result.stderr);
   assert.equal(result.stderr, "");
   assert.equal(result.stdout, ["k", ...tail, ...tail.toReversed()].join(delimiter) + "\n");
  }
 });
}

for (const limits of [{ maxFields: 300 }, { maxOutputBytes: 100 }, { maxGroupBytes: 100 }, { maxSteps: 100 }] satisfies JoinCommandsOptions["limits"][]) {
 test(`wide repeated fields retain limit checks ${JSON.stringify(limits)}`, async () => {
  const result = await run(createJoinCommand({ limits }), "a ".repeat(512) + "\n");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
 });
}


test("empty fields reuse the shared empty value without allocating views", async t => {
 const subarray = Uint8Array.prototype.subarray;
 let emptyViews = 0;
 t.mock.method(Uint8Array.prototype, "subarray", function (this: Uint8Array, start?: number, end?: number) {
  if (start !== undefined && end === start) emptyViews++;
  return subarray.call(this, start, end);
 });
 const result = await run(createJoinCommand(), "k|||\n", "k|||\n", ["-t", "|", "-e", "missing"]);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.equal(result.stdout, "k|missing|missing|missing|missing|missing|missing\n");
 assert.equal(emptyViews, 0);
});
