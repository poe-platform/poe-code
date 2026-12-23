import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf, type DfMountEntry } from "./index.js";

const mount: DfMountEntry = {
  source: "disk", fstype: "vfs", target: "/", totalBytes: 8192,
  usedBytes: 2048, totalInodes: 10, usedInodes: 2,
};
const env = { LC_ALL: "C.UTF-8" };

async function run(args: string[], mounts: DfMountEntry[]) {
  const before = structuredClone(mounts);
  const fs = createMemoryFuseFileSystem();
  const command = createDfCommand({ mounts, limits: { maxVisitedEntries: 1 } });
  let stdout = "", stderr = "";
  try {
    const result = await command.execute({
      command: "df", args: createCommandArguments(args).args, cwd: "/", env,
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(stderr, "");
    assert.deepEqual(mounts, before);
    return stdout;
  } finally {
    await fs.destroy();
  }
}

// GNU coreutils 9.7 df.c measures display columns and replaces problematic
// characters with '?'. Its print_table explicitly retains single-line sources:
// https://github.com/coreutils/coreutils/blob/v9.7/src/df.c
for (const [source, width] of [
  ["disk", 4], ["磁盘", 4], ["e\u0301", 1], ["𝄞", 1], ["😀", 2],
  ["磁盘磁盘磁盘磁盘", 16],
] as const) {
  test(`df aligns display columns for ${source}`, async () => {
    const column = Math.max(14, width);
    assert.equal(await run(["--output=source,target"], [{ ...mount, source }]),
      `Filesystem${" ".repeat(column - 10)} Mounted on\n${source}${" ".repeat(column - width)} /\n`);
  });
}

test("df sanitizes source, type, target and operand before measuring reordered columns", async () => {
  const target = "/磁\n";
  assert.equal(await run(["--output=target,source,fstype,file,size", target], [{
    ...mount, source: "dev\t\r\x1b\x7f", fstype: "v\vfs", target,
  }]), "Mounted on Filesystem     Type File 1K-blocks\n/磁?       dev????        v?fs /磁?         8\n");
});

for (const args of [[], ["-P"], ["--output=source,size,used,avail,pcent,target"]]) {
  test(`df keeps long names on one line with ${args.join(" ") || "default output"}`, async () => {
    const source = "a-long-filesystem-source-name";
    const posix = args.includes("-P");
    const suffix = posix ? "1024-blocks  Used Available Capacity Mounted on"
      : args.length ? "1K-blocks  Used Avail Use% Mounted on" : "1K-blocks  Used Available Use% Mounted on";
    const data = posix ? "          8     2         6      25% /"
      : args.length ? "        8     2     6  25% /" : "        8     2         6  25% /";
    assert.equal(await run(args, [{ ...mount, source }]),
      `Filesystem${" ".repeat(source.length - 10)} ${suffix}\n${source} ${data}\n`);
  });
}

test("sync df shares sanitized Unicode formatting", () => {
  const command = createDfCommand({ mounts: [{ ...mount, source: "e\u0301\n磁" }] });
  assert.equal(evalSyncDf(["--output=source,target"], "/", env,
    () => { throw new Error("configured mounts must not inspect files"); }, command.execute),
  "Filesystem     Mounted on\ne\u0301?磁           /\n");
});

const fileMount: DfMountEntry = {
  source: "root", target: "/", fstype: "vfs", totalBytes: 10240,
  usedBytes: 1025, totalInodes: 10, usedInodes: 2,
};

for (const operand of [[], ["/"]]) {
  const file = operand.length ? "/" : "-";
  for (const [args, expected] of [
    [["--output=file,target", ...operand], `File Mounted on\n${file}    /\n`],
    [["--output=file,target", "--total", ...operand], `File Mounted on\n${file}    /\n-    total\n`],
    [["--output", ...operand],
      "Filesystem     Type Inodes IUsed IFree IUse% 1K-blocks  Used Avail Use% File Mounted on\n"
      + `root           vfs      10     2     8   20%        10     2     9  11% ${file}    /\n`],
  ] as const) {
    test(`df file column with ${args.join(" ")}`, async () => {
      assert.equal(await run([...args], [fileMount]), expected);
    });
    test(`sync df file column with ${args.join(" ")}`, () => {
      const command = createDfCommand({ mounts: [fileMount], limits: { maxVisitedEntries: 1 } });
      assert.equal(evalSyncDf(args, "/", env,
        () => { throw new Error("configured mounts must not inspect files"); }, command.execute), expected);
    });
  }
}

// Recorded GNU coreutils 9.4 headers (LC_ALL=C, POSIXLY_CORRECT unset).
// Compare words independently of host filesystem sizes and column widths.
for (const [args, header, row] of [
  [[], "Filesystem 1K-blocks Used Available Use% Mounted on", "disk 8 2 6 25% /"],
  [["-k", "/"], "Filesystem 1K-blocks Used Available Use% Mounted on", "disk 8 2 6 25% /"],
  [["-T", "/"], "Filesystem Type 1K-blocks Used Available Use% Mounted on", "disk vfs 8 2 6 25% /"],
  [["-h", "/"], "Filesystem Size Used Avail Use% Mounted on", "disk 8.0K 2.0K 6.0K 25% /"],
  [["-P", "/"], "Filesystem 1024-blocks Used Available Capacity Mounted on", "disk 8 2 6 25% /"],
  [["--output=source,size,avail", "/"], "Filesystem 1K-blocks Avail", "disk 8 6"],
] as const) {
  for (const mode of ["async", "sync"]) {
    test(`${mode} df block header and counts for ${args.join(" ") || "default output"}`, async () => {
      const command = createDfCommand({ mounts: [mount], limits: { maxVisitedEntries: 1 } });
      const stdout = mode === "async" ? await run([...args], [mount])
        : evalSyncDf(args, "/", env,
          () => { throw new Error("configured mounts must not inspect files"); }, command.execute)!;
      assert.deepEqual(stdout.trimEnd().split("\n").map(line => line.split(" ").filter(Boolean).join(" ")),
        [header, row]);
    });
  }
}
