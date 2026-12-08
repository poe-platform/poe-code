import { expect, test } from "vitest";
import { createMemoryFileSystem } from "@poe-code/safe-fs";
import { createVfsOutput } from "./publication.js";
import type { CapabilityContext } from "../contracts.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 10, sheets: 2, operations: 20 }
};
for (const existing of [false, true]) test(`anonymous spreadsheet publication follows output alias (${existing})`, async () => {
  const memory = createMemoryFileSystem();
  await memory.mkdir("/dir");
  await memory.symlink("dir/output", "/alias");
  if (existing) await memory.writeFile("/dir/output", bytes("old"), { mode: 0o640 });
  const output = await createVfsOutput(memory.fuse!)("/alias", context);
  await output.writeStream!([bytes("new"), bytes(" content")]);
  expect((await memory.readdir("/dir")).map(entry => entry.name)).toEqual(existing ? ["output"] : []);
  await output.close();
  expect(await memory.readFile("/dir/output")).toEqual(bytes("new content"));
  expect((await memory.stat("/dir/output")).mode & 0o7777).toBe(existing ? 0o640 : 0o644);
  expect(await memory.readlink("/alias")).toBe("dir/output");
});
test("spreadsheet publication preserves concurrent writes and releases anonymous storage", async () => {
  const memory = createMemoryFileSystem();
  await memory.writeFile("/output", bytes("old"));
  const output = await createVfsOutput(memory.fuse!)("/output", context);
  await output.write(bytes("new"));
  await memory.writeFile("/output", bytes("concurrent"));
  await expect(output.close()).rejects.toMatchObject({ code: "EAGAIN" });
  await output.abort();
  expect(await memory.readFile("/output")).toEqual(bytes("concurrent"));
  expect((await memory.readdir("/")).map(entry => entry.name)).toEqual(["output"]);
});
