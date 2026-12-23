import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createExiftoolCommand } from "./command.js";
import { editPng, inspectPng, pngChunk, type TagAssignment } from "./png.js";
import cases from "./png-text-order-cases.json" with { type: "json" };

const signal = new AbortController().signal;

// Recorded ExifTool 13.59 edits: exact PNG bytes include chunk order and CRCs.
for (const entry of cases) {
  test(`PNG text positions match native ${entry.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.png", Buffer.from(entry.input, "hex"));
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const cleanups: (() => void | Promise<void>)[] = [];
    const carrier = createCommandArguments(entry.args);
    try {
      const result = await createExiftoolCommand().execute({
        command: "exiftool", args: carrier.args, argumentValues: carrier,
        fs, signal, cwd: "/", env: {}, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        registerCleanup(cleanup) { cleanups.push(cleanup); },
      });
      assert.equal(result.exitCode, entry.code, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stdout).toString(), entry.stdout);
      assert.equal(Buffer.from(await readFuseFile(fs, "/image.png")).toString("hex"), entry.image);
      if (entry.backup !== null) {
        assert.equal(Buffer.from(await readFuseFile(fs, "/image.png_original")).toString("hex"), entry.backup);
      }
      assert.equal((await readFuseDirectory(fs, "/")).length, entry.backup === null ? 1 : 2);
    } finally {
      for (const cleanup of cleanups) await cleanup();
    }
  });
}

test("interleaved PNG edits retain each position, unrelated bytes and unchanged duplicates", () => {
  const base = Buffer.from(cases[0]!.input, "hex");
  const header = base.subarray(0, 33), image = base.subarray(-39);
  const text = (name: string, value: string): Uint8Array => pngChunk("tEXt", new TextEncoder().encode(name + "\0" + value));
  const title = text("Title", "10"), author = text("Author", "Blue"), keep = text("Title", "keep");
  const unknown = pngChunk("vpAg", new Uint8Array([1, 2, 3]));
  const tail = Buffer.from("trailer");
  const input = Buffer.concat([header, title, author, unknown, keep, image, tail]);
  const edits: { assignments: TagAssignment[]; chunks: Uint8Array[] }[] = [
    { assignments: [{ name: "Title", operation: "set", value: "new" }], chunks: [text("Title", "new"), author, unknown, text("Title", "new")] },
    { assignments: [{ name: "Title", operation: "add", value: "2" }], chunks: [text("Title", "12"), author, unknown, keep] },
    { assignments: [{ name: "Title", operation: "remove", value: "10" }], chunks: [author, unknown, keep] },
    { assignments: [{ name: "Title", operation: "remove", value: "missing" }], chunks: [title, author, unknown, keep] },
    { assignments: [
      { name: "Author", operation: "set", value: "Red" },
      { name: "Title", operation: "add", value: "2" },
      { name: "Description", operation: "set", value: "added" },
    ], chunks: [text("Title", "12"), text("Author", "Red"), unknown, keep, text("Description", "added")] },
  ];
  for (const { assignments, chunks } of edits) {
    const output = editPng(input, assignments, { signal });
    assert.deepEqual(Buffer.from(output), Buffer.concat([header, ...chunks, image, tail]));
    assert.doesNotThrow(() => inspectPng(output, { signal }));
    assert.throws(() => editPng(input, assignments, { signal, maxOutputBytes: output.length - 1 }), /output/);
  }
  assert.deepEqual(input, Buffer.concat([header, title, author, unknown, keep, image, tail]));
});
