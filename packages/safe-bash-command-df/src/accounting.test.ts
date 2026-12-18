import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseStat } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf, type DfCommandsOptions } from "./index.js";

async function run(args: string[], options: DfCommandsOptions, fs: CommandContext["fs"] = createMemoryFuseFileSystem()) {
  let stdout = "", stderr = "";
  const result = await createDfCommand(options).execute({
    command: "df", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

function rows(output: string) {
  return output.trim().split("\n").slice(1).map(line => line.split(" ").filter(Boolean));
}

const mount = { source: "disk", fstype: "vfs", target: "/", totalBytes: 1000, usedBytes: 600, totalInodes: 100, usedInodes: 60 };
// GNU coreutils 9.7 df.c PCENT_FIELD: ceil(used * 100 / (used + available)).
// null represents an unknown sandbox counter; omitted availability is total - used.
const cases = [
  { name: "ordinary capacity", values: {}, expected: ["1000", "600", "400", "60%", "100", "60", "40", "60%"] },
  { name: "reserved blocks", values: { availableBytes: 300 }, expected: ["1000", "600", "300", "67%", "100", "60", "40", "60%"] },
  { name: "negative availability", values: { availableBytes: -100, availableInodes: -10 }, expected: ["1000", "600", "-100", "120%", "100", "60", "-10", "120%"] },
  { name: "usage above capacity", values: { usedBytes: 1200, usedInodes: 120 }, expected: ["1000", "1200", "-200", "120%", "100", "120", "-20", "120%"] },
  { name: "unknown availability", values: { availableBytes: null, availableInodes: null }, expected: ["1000", "600", "-", "-", "100", "60", "-", "-"] },
  { name: "unknown usage", values: { usedBytes: null, usedInodes: null }, expected: ["1000", "-", "-", "-", "100", "-", "-", "-"] },
  { name: "unknown capacity with known usage", values: { totalBytes: null, availableBytes: 400, totalInodes: null, availableInodes: 40 }, expected: ["-", "600", "400", "60%", "-", "60", "40", "60%"] },
  { name: "empty capacity", values: { totalBytes: 0, usedBytes: 0, totalInodes: 0, usedInodes: 0 }, expected: ["0", "0", "0", "-", "0", "0", "0", "-"] },
];

for (const { name, values, expected } of cases) {
  test(`df accounting: ${name}`, async () => {
    const options = { mounts: [{ ...mount, ...values }] };
    const args = ["-B1", "--output=size,used,avail,pcent,itotal,iused,iavail,ipcent", "/"];
    const result = await run(args, options);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(rows(result.stdout), [expected]);
    assert.equal(evalSyncDf(args, "/", {}, () => undefined, createDfCommand(options).execute), result.stdout);
  });
}

test("df totals sum independent availability and round signed block magnitudes upward", async () => {
  const options = { mounts: [{ ...mount, availableBytes: -1 }, { ...mount, source: "second", target: "/second", availableBytes: 301 }] };
  const args = ["-B100", "--output=source,size,used,avail,pcent", "--total"];
  const result = await run(args, options);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(rows(result.stdout), [["disk", "10", "6", "-1", "101%"], ["second", "10", "6", "4", "67%"], ["total", "20", "12", "3", "80%"]]);
  assert.equal(evalSyncDf(args, "/", {}, () => undefined, createDfCommand(options).execute), result.stdout);
  for (const flag of ["-h", "-H"]) {
    const human = await run([flag, "--output=avail"], { mounts: [{ ...mount, availableBytes: -2048 }] });
    assert.deepEqual(rows(human.stdout), [[flag === "-h" ? "-2.0K" : "-2.1k"]]);
  }
});

test("df counts allocated bytes and unique inodes without capping capacity or crossing mounts", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/tmp");
  await writeFuseFile(base, "/file", new Uint8Array(8192));
  await linkFusePath(base, "/file", "/alias");
  await writeFuseFile(base, "/tmp/file", new Uint8Array(16384));
  const before = await statFusePath(base, "/file");
  const allocation = (stat: FuseStat): FuseStat => ({ ...stat, allocatedBytes: stat.type === "directory" ? 1024n : 512n });
  const fs = { ...base, async lookup(...args: Parameters<typeof base.lookup>) {
    const entry = await base.lookup(...args);
    return { ...entry, attr: allocation(entry.attr) };
  }, async getattr(...args: Parameters<typeof base.getattr>) {
    const stat = await base.getattr(...args);
    return allocation(stat);
  } };
  const result = await run(["-B1", "--output=source,used,avail,pcent,iused,iavail,ipcent"], { totalBytes: 1024, totalInodes: 1, limits: { maxVisitedEntries: 5 } }, fs);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(rows(result.stdout), [["sandbox-vfs", "1536", "-512", "150%", "2", "-1", "200%"], ["tmpfs", "1536", "268433920", "1%", "2", "262142", "1%"]]);
  assert.deepEqual(await statFusePath(base, "/file"), before);
  assert.equal((await readFuseFile(base, "/file")).length, 8192);
  const refused = await run(["/"], { limits: { maxVisitedEntries: 4 } }, fs);
  assert.deepEqual(refused, { exitCode: 1, stdout: "", stderr: "df: visited entry budget exceeded\n" });
});

test("df reports unknown allocation instead of using apparent lengths", async () => {
  const base = createMemoryFuseFileSystem();
  await mkdirFusePath(base, "/tmp");
  await writeFuseFile(base, "/file", new Uint8Array(8192));
  await linkFusePath(base, "/file", "/alias");
  const result = await run(["--output=used,avail,pcent,iused", "/"], {}, base);
  assert.deepEqual({ ...result, stdout: rows(result.stdout) }, { exitCode: 0, stdout: [["-", "-", "-", "2"]], stderr: "" });
  // The synchronous inspector has no allocated bytes or qualified inode identity.
  assert.equal(evalSyncDf(["/"], "/", {}, () => ({ type: "directory", size: 0 })), undefined);
});
