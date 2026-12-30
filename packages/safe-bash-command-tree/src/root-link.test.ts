import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/r/sub/deep/empty", { recursive: true });
  for (const path of ["one.ts", "two.js", "deep/end.ts"]) await writeFuseFile(fs, `/r/sub/${path}`, new Uint8Array([1]));
  await symlinkFusePath(fs, "sub", "/r/linkdir");
  return fs;
}

async function run(fs: FuseFileSystem, args: readonly string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTreeCommand().execute({
    command: "tree", args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.equal(Buffer.concat(stderr).toString(), "");
  return Buffer.concat(stdout).toString();
}

// Recorded tree 2.2.1 reproduction; neighboring JSON output also checked with 2.1.1.
const listing = "r/linkdir\n|-- deep\n|   |-- empty\n|   `-- end.ts\n|-- one.ts\n`-- two.js\n";

// Recorded tree 2.2.1 and 2.1.1 outputs, including slash-terminated operands.
for (const flags of [["-F"], ["-l", "-F"], ["-Q", "-F"]]) {
  for (const [operand, suffix] of [
    ["dir", "/"], ["dir/", "/"], ["dir///", "/"], ["./dir/", "/"],
    ["alias", "@"], ["alias/", "/"], ["alias///", "/"], ["./alias/", "/"],
  ]) {
    test(`tree ${flags.join(" ")} classifies root ${operand}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/dir/sub", { recursive: true });
        await writeFuseFile(fs, "/dir/leaf", new Uint8Array([120]));
        await writeFuseFile(fs, "/dir/sub/child", new Uint8Array([121]));
        await symlinkFusePath(fs, "dir", "/alias");
        const expected = flags.includes("-Q")
          ? `"${operand}"${suffix}\n|-- "leaf"\n\`-- "sub"/\n    \`-- "child"\n`
          : `${operand}${suffix}\n|-- leaf\n\`-- sub/\n    \`-- child\n`;
        assert.equal(await run(fs, ["-n", "--noreport", "--charset=ASCII", ...flags, operand!]), expected);
      } finally { await fs.destroy(); }
    });
  }
}

// Recorded Tree 2.1.1 and 2.2.1 outputs: -d suppresses directory slashes, but not root @.
for (const flags of [["-d", "-F"], ["-F", "-d"], ["-dF"], ["-Fd"]]) {
  for (const display of [[], ["-Q"], ["-f"], ["-l"]]) {
    test(`tree ${[...flags, ...display].join(" ")} suppresses directory classification slashes`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/d/sub", { recursive: true });
      await symlinkFusePath(fs, "d", "/alias");
      for (const root of ["d", "alias"]) {
        const quote = display.includes("-Q") ? '"' : "";
        const child = display.includes("-f") ? `${root}/sub` : "sub";
        assert.equal(await run(fs, ["-n", "--charset=ASCII", ...flags, ...display, root]),
          `${quote}${root}${quote}${root === "alias" ? "@" : ""}\n\`-- ${quote}${child}${quote}\n\n2 directories\n`);
      }
    });
  }
}

test("directory link operands are traversed with and without -l", async () => {
  const fs = await fixture();
  try {
    for (const flags of [[], ["-l"], ["--prune"]]) {
      const expected = flags.includes("--prune")
        ? "r/linkdir\n|-- deep\n|   `-- end.ts\n|-- one.ts\n`-- two.js\n\n2 directories, 3 files\n"
        : `${listing}\n3 directories, 3 files\n`;
      assert.equal(await run(fs, [...flags, "r/linkdir"]), expected);
    }
    assert.equal(await run(fs, ["-l", "r/linkdir", "r/linkdir"]), `${listing}${listing}\n6 directories, 6 files\n`);
    assert.equal(await run(fs, ["-L1", "r/linkdir"]), "r/linkdir\n|-- deep\n|-- one.ts\n`-- two.js\n\n2 directories, 2 files\n");
    const [root, report] = JSON.parse(await run(fs, ["-Ji", "r/linkdir"]));
    assert.deepEqual(root, { type: "link", name: "r/linkdir", contents: [
      { type: "directory", name: "deep", contents: [{ type: "directory", name: "empty" }, { type: "file", name: "end.ts" }] },
      { type: "file", name: "one.ts" }, { type: "file", name: "two.js" },
    ] });
    assert.deepEqual(report, { type: "report", directories: 3, files: 3 });
  } finally { await fs.destroy(); }
});

test("root link traversal preserves nested links and cycle detection", async () => {
  const fs = await fixture();
  try {
    await symlinkFusePath(fs, ".", "/r/sub/back");
    for (const flags of [[], ["-l"]]) {
      const cycle = flags.length ? "  [recursive, not followed]" : "";
      assert.equal(await run(fs, [...flags, "r/linkdir"]), listing.replace("|-- deep", `|-- back -> .${cycle}\n|-- deep`) + "\n4 directories, 3 files\n");
    }
  } finally { await fs.destroy(); }
});

test("root link scans retain the target directory inode", async () => {
  const fs = await fixture();
  try {
    const directory = await statFusePath(fs, "/r/sub");
    const rows = await Promise.all(["deep", "deep/empty", "deep/end.ts", "one.ts", "two.js"].map(async path => {
      const attr = await statFusePath(fs, `/r/sub/${path}`);
      return { path: new TextEncoder().encode(path), type: attr.type, attr };
    }));
    let scans = 0;
    Reflect.set(fs, "scanTree", async (ino: Parameters<FuseFileSystem["getattr"]>[0]) => {
      scans++;
      const stat = await fs.getattr(ino);
      assert.equal(stat.type, "directory");
      assert.equal(stat.ino, directory.ino);
      return rows;
    });
    assert.equal(await run(fs, ["r/linkdir"]), `${listing}\n3 directories, 3 files\n`);
    assert.equal(scans, 1);
  } finally { await fs.destroy(); }
});
