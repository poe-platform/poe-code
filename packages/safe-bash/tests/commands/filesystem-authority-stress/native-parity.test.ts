import { linkFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { command } from "./helpers.js";
import { nativeFixtures } from "./native-fixtures.js";

const encoded = readFileSync(new URL("./native-gnu-9.7.json", import.meta.url));
interface Observation {
  name: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  entries: Record<string, { kind: "file" | "symlink"; value: string }>;
}
const evidence = JSON.parse(encoded.toString()) as { observations: Observation[] };

for (const fixture of nativeFixtures) test(`GNU 9.7: ${fixture.name}`, async context => {
  context.diagnostic(`Frozen native evidence SHA256 ${createHash("sha256").update(encoded).digest("hex")}`);
  const expected = evidence.observations.find(row => row.name === fixture.name);
  assert.ok(expected);
  const base = createMemoryFuseFileSystem();
  for (const [name, data] of Object.entries(fixture.files)) await writeFuseFile(base, `/${name}`, Buffer.from(data, "base64"));
  for (const [name, target] of Object.entries(fixture.links ?? {})) await symlinkFusePath(base, target, `/${name}`);
  for (const [name, target] of Object.entries(fixture.hardlinks ?? {})) await linkFusePath(base, `/${target}`, `/${name}`);
  // Existing regular-file overwrite is supported through same-device rename;
  // the other move fixtures continue to exercise the cross-device fallback.
  const fs = base;
  if (fixture.command === "mv" && fixture.name !== "move binary overwrite") fs.rename = async () => { throw new FsError("EXDEV"); };
  const actual = await command(fixture.command, fixture.args, fs);
  const entries: Observation["entries"] = {};
  for (const { name: nameBytes } of (await readFuseDirectory(base, "/")).sort((left, right) => Buffer.from(left.name).toString().localeCompare(Buffer.from(right.name).toString()))) {
    const name = Buffer.from(nameBytes).toString();
    const stat = await statFusePath(base, `/${name}`, {followFinal:false});
    entries[name] = stat.type === "symlink" ? { kind: "symlink", value: await readlinkFusePath(base, `/${name}`) }
      : { kind: "file", value: Buffer.from(await readFuseFile(base, `/${name}`)).toString("base64") };
  }
  assert.deepEqual(entries, expected.entries, "resulting bytes and directory entries match the isolated GNU run");
  assert.equal(actual.exitCode, expected.exitCode, `${actual.stderr || "no virtual diagnostic"}; GNU: ${expected.stderr}`);
  assert.equal(actual.stdout, expected.stdout);
  assert.equal(actual.stderr.length === 0, expected.stderr.length === 0);
});
