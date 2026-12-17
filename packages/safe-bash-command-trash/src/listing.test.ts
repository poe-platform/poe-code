import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTrashCommand, type TrashItem } from "./index.js";

// Format recorded in upstream trash-cli's trash-list(1) EXAMPLES.
const items = [
  { item: "private-id", deletionDate: "2008-06-23T21:57:26", path: "/home/andrea/src/bluetrash/pippo" },
  { item: "another-id", deletionDate: "2008-06-23T21:50:41", path: "/home/andrea/café notes" },
];
const output = "2008-06-23 21:57:26 /home/andrea/src/bluetrash/pippo\n"
  + "2008-06-23 21:50:41 /home/andrea/café notes\n";

async function list(entries: readonly TrashItem[], maxOutputBytes?: number) {
  let stdout = "", stderr = "";
  const result = await createTrashCommand({
    backend: {
      async list() { return entries; },
      async put() { assert.fail("listing must not trash files"); },
      async restore() { assert.fail("listing must not restore files"); },
    },
    ...(maxOutputBytes === undefined ? {} : { limits: { maxOutputBytes } }),
  }, "trash-list").execute({
    command: "trash-list", args: [], cwd: "/", env: {},
    fs: {} as CommandContext["fs"], stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("trash-list prints upstream date/time and paths without backend IDs", async () => {
  assert.deepEqual(await list(items), { exitCode: 0, stdout: output, stderr: "" });
});

test("trash-list leaves an empty trash listing empty", async () => {
  assert.deepEqual(await list([]), { exitCode: 0, stdout: "", stderr: "" });
});

test("trash-list counts formatted UTF-8 output against its byte limit", async () => {
  const bytes = new TextEncoder().encode(output).length;
  assert.deepEqual(await list(items, bytes), { exitCode: 0, stdout: output, stderr: "" });
  assert.deepEqual(await list(items, bytes - 1), {
    exitCode: 1, stdout: output.slice(0, output.indexOf("\n") + 1),
    stderr: "trash-list: trash listing exceeds output limit\n",
  });
});
