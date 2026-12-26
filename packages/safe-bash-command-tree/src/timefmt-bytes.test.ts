import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, resolveFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes } from "safe-bash-contracts";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of ["ascii", "é", ".hidden"]) await writeFuseFile(fs, `/d/${name}`, Buffer.from(name));
  for (const path of ["/d", "/d/ascii", "/d/é", "/d/.hidden"]) {
    const entry = await resolveFusePath(fs, path);
    try { await fs.setattr!(entry.ino, { mtimeNs: 946684800000000000n }); }
    finally { await entry.forget(); }
  }
  return fs;
}

async function run(fs: FuseFileSystem, args: (string | Uint8Array)[], locale: string, options: TreeCommandsOptions = {}) {
  const argumentValues = createCommandArguments(args.map(arg => typeof arg === "string" ? arg : shellValueFromBytes(arg)));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTreeCommand(options).execute({ command: "tree", args: argumentValues.args, argumentValues,
    fs, cwd: "/", env: { LC_ALL: locale, TZ: "UTC" }, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) };
}

// Recorded tree 2.2.1 timestamp literals and filename rendering, restricted to
// the directory, ASCII child and UTF-8 child from the reference fixture.
for (const locale of ["C", "C.UTF-8"]) for (const charset of ["ASCII", "UTF-8"]) {
  for (const [name, format, timestamp] of [
    ["raw FF", Buffer.from([65, 255, 37, 89, 90]), Buffer.from([65, 255, 50, 48, 48, 48, 90])],
    ["UTF-8", Buffer.from("Aé%YZ"), Buffer.from("Aé2000Z")],
    ["ASCII control", Buffer.from("A%YZ"), Buffer.from("A2000Z")],
  ] as const) for (const attached of [false, true]) {
    test(`tree timefmt ${locale}/${charset}/${name}/${attached ? "attached" : "separate"}`, async t => {
      const fs = await fixture();
      t.after(() => fs.destroy());
      const args = attached ? [Buffer.concat([Buffer.from("--timefmt="), format])] : ["--timefmt", format];
      const first = charset === "ASCII" ? "|-- " : "├── ";
      const last = charset === "ASCII" ? "`-- " : "└── ";
      const child = locale === "C" ? "\\303\\251" : "é";
      assert.deepEqual(await run(fs, [`--charset=${charset}`, "--noreport", ...args, "d"], locale), {
        exitCode: 0, stderr: Buffer.alloc(0), stdout: Buffer.concat([
          Buffer.from("["), timestamp, Buffer.from(`]  d\n${first}[`), timestamp,
          Buffer.from(`]  ascii\n${last}[`), timestamp, Buffer.from(`]  ${child}\n`),
        ]),
      });
    });
  }
}

test("tree timefmt preserves literal bytes with metadata first, filters and filename quoting", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const result = await run(fs, ["--charset=ASCII", "--noreport", "--metafirst", "-Q", "-P", "ascii",
    "--timefmt", Buffer.from([255, 37, 89]), "d"], "C");
  assert.deepEqual(result, { exitCode: 0, stderr: Buffer.alloc(0), stdout: Buffer.concat([
    Buffer.from([91, 255]), Buffer.from('2000]  "d"\n['), Buffer.from([255]), Buffer.from('2000]  `-- "ascii"\n'),
  ]) });
});

test("tree timefmt output limits count original bytes", async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const args = ["--noreport", "-i", "-P", "absent", "--timefmt", Buffer.from([255, 37, 89]), "d"];
  assert.deepEqual(await run(fs, args, "C", { limits: { maxOutputBytes: 11 } }), {
    exitCode: 0, stderr: Buffer.alloc(0), stdout: Buffer.concat([Buffer.from([91, 255]), Buffer.from("2000]  d\n")]),
  });
  await assert.rejects(run(fs, args, "C", { limits: { maxOutputBytes: 10 } }), { code: "EFBIG" });
});

for (const [format, time] of [
  [Buffer.from("Aé%YZ"), "Aé2000Z"],
  [Buffer.from("\uFEFF%Y"), "\uFEFF2000"],
  [Buffer.from([255, 37, 89]), "�2000"],
] as const) test(`tree timefmt retains JSON text decoding for ${format.toString("hex")}`, async t => {
  const fs = await fixture();
  t.after(() => fs.destroy());
  const result = await run(fs, ["-Ji", "--noreport", "-P", "absent", "--timefmt", format, "d"], "C");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stderr, Buffer.alloc(0));
  assert.deepEqual(JSON.parse(result.stdout.toString()), [{ type: "directory", name: "d", time }]);
});
