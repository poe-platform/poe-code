import { mkdirFusePath, readFuseDirectory, readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import * as entry from "../../src/index.js";

for (const selection of ["--pages=1", "--pages 1", "+1", "+1:1"]) {
  test(`pr accepts GNU page selection ${selection}`, async () => {
    const fs = entry.createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/data", new TextEncoder().encode("alpha\nbeta\n"));
    await setattrFusePath(fs, "/data", {atimeNs:BigInt(1577934245000)*1000000n,mtimeNs:BigInt(1577934245000)*1000000n});
    const shell = new entry.Shell({ fs: fs, env: { LC_ALL: "C", TZ: "UTC" } }).use(entry.agentCommands());
    try {
      assert.deepEqual(await shell.exec(`pr ${selection} /data`), await shell.exec("pr /data"));
    } finally { await shell.dispose(); }
  });
}

for (const selection of ["--pages=2:2", "--pages 2:2", "+2:2"]) {
  test(`pr selects later pages with original line numbers using ${selection}`, async () => {
    const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.agentCommands());
    try {
      const result = await shell.exec(`pr -t -l2 -n ${selection}`, { stdin: "a\nb\nc\nd\ne\nf\n" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "    3\tc\n    4\td\n");
      assert.equal(result.stderr, "");
    } finally { await shell.dispose(); }
  });
}

for (const [args, input, expected, expectedStderr = ""] of [
  ["-t -l2 --pages=2", "a\nb\nc\nd\ne\n", "c\nd\ne\n"],
  ["-t -l2 +4", "a\nb\nc\n", "", "pr: starting page number 4 exceeds page count 2\n"],
  ["-t -l2 -2 -w9 +2:2", "1\n2\n3\n4\n5\n6\n7\n8\n9\n", "5    7\n6    8\n"],
  ["-t -l2 +2:2", "a\f\nb\f\nc\n", "b\n\f"],
] as const) {
  test(`pr page selection preserves pagination for ${args}`, async () => {
    const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.agentCommands());
    try {
      const result = await shell.exec(`pr ${args}`, { stdin: input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, expectedStderr);
    } finally { await shell.dispose(); }
  });
}

test("pr page selection keeps header page numbers and honors the operand delimiter", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/+2", new TextEncoder().encode("literal\n"));
  const shell = new entry.Shell({ fs: fs, env: { LC_ALL: "C", TZ: "UTC" } })
    .use(entry.agentCommands({ pr: { clock: () => 946684800000 } }));
  try {
    const result = await shell.exec("pr -l11 +2:2", { stdin: "a\nb\nc\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "\n\n2000-01-01 00:00                                                  Page 2\n\n\nb\n\n\n\n\n\n");
    assert.equal((await shell.exec("pr -t -- +2")).stdout, "literal\n");
  } finally { await shell.dispose(); }
});

for (const range of ["0", "2:1", "1:", "1:2:3", "no", "2147483648"]) {
  test(`pr refuses invalid page selection ${range}`, async () => {
    const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.agentCommands());
    try {
      const result = await shell.exec(`pr --pages=${range}`, { stdin: "a\n" });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("invalid page range"));
    } finally { await shell.dispose(); }
  });
}

test("the default preset and public factories expose pr", () => {
  assert.equal(entry.createAgentCommands().filter(command => command.name === "pr").length, 1);
  for (const name of ["createPrCommand", "createPrCommands", "prCommands"]) {
    assert.ok(name in entry, `Missing public export: ${name}`);
  }
});

test("a saved script paginates a virtual file into balanced native columns", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const input = new TextEncoder().encode("1\n2\n3\n4\n5\n6\n7\n");
  await writeFuseFile(fs, "/work/input", input);
  await writeFuseFile(fs, "/work/workflow.sh", new TextEncoder().encode("pr -3 -t -w20 input\n"));
  const shell = new entry.Shell({ fs: fs, cwd: "/work" }).use(entry.agentCommands());
  try {
    const result = await shell.exec("sh workflow.sh");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1      4      6\n2      5      7\n3\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/work/input"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/work")).map(item => new TextDecoder().decode(item.name)), ["input", "workflow.sh"]);
  } finally { await shell.dispose(); }
});

test("pr merges numbered virtual files without truncating separated fields", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/left", new TextEncoder().encode("1\n2\n3\n4\n"));
  await writeFuseFile(fs, "/work/right", new TextEncoder().encode("A\nB\nC\n"));
  const shell = new entry.Shell({ fs: fs, cwd: "/work" }).use(entry.agentCommands());
  try {
    const result = await shell.exec("pr -m -t -n -s: left right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1\t1:A\n    2\t2:B\n    3\t3:C\n    4\t4:\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("the aggregate forwards the pr clock without reading nested replacement", async () => {
  let samples = 0;
  const options = { clock: () => { samples++; return 946684800000; } };
  Object.defineProperty(options, "replace", { enumerable: true, get() { throw new Error("Unexpected nested replace"); } });
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()), env: { LC_ALL: "C", TZ: "UTC" } })
    .use(entry.agentCommands({ pr: options }));
  try {
    const result = await shell.exec("pr -h TITLE -l12", { stdin: "1\n2\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "\n\n2000-01-01 00:00                      TITLE                       Page 1\n\n\n1\n2\n\n\n\n\n\n");
    assert.equal(result.stderr, "");
    assert.equal(samples, 1);
  } finally { await shell.dispose(); }
});

test("the aggregate forwards pr input limits", async () => {
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) })
    .use(entry.agentCommands({ pr: { limits: { maxInputBytes: 2 } } }));
  try {
    const result = await shell.exec("pr -t", { stdin: "abc\n" });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /limit/u);
  } finally { await shell.dispose(); }
});

test("pr uses command-local timezone and UTF-8 filename widths in redirected reports", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/界.txt", new TextEncoder().encode("a\n"));
  await setattrFusePath(fs, "/界.txt", { mtimeNs: 946684800000000000n });
  const shell = new entry.Shell({ fs, env: { LC_ALL: "C", TZ: "UTC" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("LC_ALL=C.UTF-8 TZ=Asia/Kathmandu pr -l12 -w40 界.txt > /report");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/report")),
      "\n\n2000-01-01 05:45      界.txt      Page 1\n\n\na\n\n\n\n\n\n\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/界.txt")), "a\n");
  } finally { await shell.dispose(); }
});
