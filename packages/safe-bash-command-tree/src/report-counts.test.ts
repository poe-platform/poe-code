import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createTreeCommand, type TreeCommandsOptions } from "./index.js";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";

async function run(args: readonly string[], options: TreeCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context: CommandContext = { command: "tree", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides };
  const result = await createTreeCommand(options).execute(context);
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["tree-input", "tree-input/sub", "empty", "files", "hidden", "dirs", "dirs/empty", "links"]) await mkdirFusePath(fs, `/${directory}`);
  for (const name of ["tree-input/a.txt", "tree-input/sub/b.txt", "files/one", "hidden/.secret"]) await writeFuseFile(fs, `/${name}`, new Uint8Array());
  await symlinkFusePath(fs, "../tree-input/sub", "/links/dir");
  await symlinkFusePath(fs, "absent", "/links/broken");
  return fs;
}

const cases: readonly [string, readonly string[], number, number | undefined][] = [
  ["populated root", ["tree-input"], 2, 2],
  ["empty root", ["empty"], 0, 0],
  ["file-only populated root", ["files"], 1, 1],
  ["empty child directory", ["dirs"], 2, 0],
  ["hidden-only root", ["hidden"], 0, 0],
  ["hidden included", ["-a", "hidden"], 1, 1],
  ["all entries excluded", ["-I", "*", "tree-input"], 0, 0],
  ["all files filtered", ["-P", "none", "files"], 0, 0],
  ["directory-only empty report", ["-d", "files"], 0, undefined],
  ["directory-only populated report", ["-d", "tree-input"], 2, undefined],
  ["depth-one displayed entries", ["-L1", "tree-input"], 2, 1],
  ["repeated roots accumulate", ["tree-input", "tree-input"], 4, 4],
  ["empty, populated and file roots accumulate", ["empty", "tree-input", "files/one"], 2, 3],
  ["directory and broken links", ["links"], 2, 1],
  ["followed directory links", ["-l", "links"], 2, 2],
];

// Recorded Tree 2.2.1 counts: synthetic roots count even with no displayed children.
for (const mode of ["--fromfile", "--fromtabfile"]) {
  for (const [name, input, flags, files] of [
    ["empty", "", [], 0],
    ["blank", "\n\n", [], 0],
    ["filtered", "file\n", ["-P", "missing"], 0],
    ["populated", "file\n", [], 1],
    ["directory-only", "file\n", ["-d"], undefined],
  ] as const) {
    for (const operands of [[], ["list"], ["list", "other"]]) {
      test(`tree 2.2.1 path-list count: ${mode} ${name} ${operands.join(" ") || "stdin"}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        for (const operand of operands) await writeFuseFile(fs, `/${operand}`, new TextEncoder().encode(input));
        const directories = operands.length || 1;
        const fileCount = files === undefined ? undefined : files * directories;
        const args = [mode, "--charset=ASCII", ...flags, ...operands];
        for (const [format, options] of [["text", []], ["json", ["-J"]], ["xml", ["-X"]], ["noreport", ["--noreport"]]] as const) {
          const result = await run([...args, ...options], {},
            { fs, stdin: toByteSource(input) });
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          if (format === "json") {
            assert.deepEqual(JSON.parse(result.stdout).at(-1), { type: "report", directories,
              ...(fileCount === undefined ? {} : { files: fileCount }) });
          } else if (format === "xml") {
            assert.ok(result.stdout.includes(`<directories>${directories}</directories>`), result.stdout);
            if (fileCount === undefined) assert.ok(!result.stdout.includes("<files>"), result.stdout);
            else assert.ok(result.stdout.includes(`<files>${fileCount}</files>`), result.stdout);
          } else {
            const roots = (operands.length ? operands : ["."]).map(root => `${root}\n${files === 1 ? "`-- file\n" : ""}`).join("");
            const report = `${directories} ${directories === 1 ? "directory" : "directories"}${fileCount === undefined ? "" : `, ${fileCount} ${fileCount === 1 ? "file" : "files"}`}\n`;
            assert.equal(result.stdout, roots + (format === "text" ? `\n${report}` : ""));
          }
        }
      });
    }
  }
}

for (const [name, args, directories, files] of cases) test(`tree 2.2.1 count retained: ${name}`, async () => {
  const fs = await fixture();
  for (const charset of ["ASCII", "UTF-8"]) {
    const env = { TREE_CHARSET: charset };
    const text = await run(args, {}, { fs: fs, env });
    const report = `${directories} ${directories === 1 ? "directory" : "directories"}${files === undefined ? "" : `, ${files} ${files === 1 ? "file" : "files"}`}\n`;
    assert.equal(text.exitCode, 0, text.stderr);
    assert.equal(text.stderr, "");
    assert.ok(text.stdout.endsWith(`\n${report}`));
    const json = await run(["-Ji", ...args], {}, { fs: fs, env });
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(json.stderr, "");
    assert.deepEqual(JSON.parse(json.stdout).at(-1), { type: "report", directories, ...(files === undefined ? {} : { files }) });
  }
});

test("original strict breadth output remains different; native modern count is preserved", async () => {
  const result = await run(["tree-input"], {}, { fs: (await fixture()), env: { LANG: "C", LC_ALL: "C" } });
  assert.equal(result.stdout, "tree-input\n|-- a.txt\n`-- sub\n    `-- b.txt\n\n2 directories, 2 files\n");
  const unicode = await run(["tree-input"], {}, { fs: (await fixture()), env: { LC_ALL: "C", TREE_CHARSET: "UTF-8" } });
  assert.equal(unicode.stdout, "tree-input\n├── a.txt\n└── sub\n    └── b.txt\n\n2 directories, 2 files\n");
  assert.notEqual(unicode.stdout, "tree-input\n├── a.txt\n└── sub\n    └── b.txt\n\n1 directory, 2 files\n");
});

test("tree batches child metadata through statChildren", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/d/sub", { recursive: true });
  for (let i = 0; i < 1200; i++) await writeFuseFile(backing, `/d/f${i}`, new Uint8Array(1));
  await writeFuseFile(backing, "/d/sub/inner", new Uint8Array(1));
  const expected = await run(["/d"], {}, { fs: backing });
  const batches: number[] = [];
  let lookups = 0;
  const batching: FuseFileSystem = { ...backing,
    async lookup(...args: Parameters<FuseFileSystem["lookup"]>) {
      if (new TextDecoder().decode(args[1]).startsWith("f")) lookups++;
      return backing.lookup(...args);
    },
    async statChildren(parent, names) {
      batches.push(names.length);
      return Promise.all(names.map(async name => {
        const entry = await backing.lookup(parent, name);
        await backing.forget(entry.ino, 1);
        return entry.attr;
      }));
    } };
  const result = await run(["/d"], {}, { fs: batching });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected.stdout);
  assert.deepEqual(batches, [1000, 201, 1]);
  assert.equal(lookups, 0);
});
