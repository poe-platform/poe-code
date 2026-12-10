import { expect, test } from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { createVfsOutput } from "./publication.js";
import type { CapabilityContext } from "../contracts.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 10, sheets: 2, operations: 20 }
};
for (const existing of [false, true]) test(`anonymous spreadsheet publication follows output alias (${existing})`, async () => {
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, "/dir");
  await symlinkFusePath(memory, "dir/output", "/alias");
  if (existing) await writeFuseFile(memory, "/dir/output", bytes("old"), { mode: 0o640 });
  const output = await createVfsOutput(memory)("/alias", context);
  await output.writeStream!([bytes("new"), bytes(" content")]);
  expect((await readFuseDirectory(memory, "/dir")).map(entry => entry.name)).toEqual(existing ? [bytes("output")] : []);
  await output.close();
  expect(await readFuseFile(memory, "/dir/output")).toEqual(bytes("new content"));
  const mode = (await statFusePath(memory, "/dir/output")).mode;
  expect(mode).toBeDefined();
  expect(mode! & 0o7777).toBe(existing ? 0o640 : 0o644);
  expect(await readlinkFusePath(memory, "/alias")).toBe("dir/output");
});
test("spreadsheet publication preserves concurrent writes and releases anonymous storage", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/output", bytes("old"));
  const output = await createVfsOutput(memory)("/output", context);
  await output.write(bytes("new"));
  await writeFuseFile(memory, "/output", bytes("concurrent"));
  await expect(output.close()).rejects.toMatchObject({ code: "EAGAIN" });
  await output.abort();
  expect(await readFuseFile(memory, "/output")).toEqual(bytes("concurrent"));
  expect((await readFuseDirectory(memory, "/")).map(entry => entry.name)).toEqual([bytes("output")]);
});
