import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts";
import { createTreeCommand, evalSyncTree, type TreeCommandsOptions } from "./index.js";
import { WalkBudget } from "./io.js";
import { settings } from "./options.js";
import { compile, matches } from "./pattern.js";

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  for (const directory of ["/work/src/deep", "/work/empty", "/work/docs", "/work/cache", "/work/nested/cache"]) {
    await mkdirFusePath(fs, directory, { recursive: true });
  }
  for (const name of ["a.ts", "README.TXT", "src/a.ts", "src/deep/b.ts", "src/no.txt", "docs/readme.md", "cache/drop", "nested/cache/drop", "literal*"]) {
    await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
  }
  const context: CommandContext = { command: "tree", args: [], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} } };
  async function run(args: string[], options: TreeCommandsOptions = {}, env = {}) {
    let stdout = "", stderr = "";
    const result = await createTreeCommand(options).execute({ ...context, args, env,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { exitCode: result.exitCode, stdout, stderr };
  }
  return { fs, context, run };
}

// Compact recorded tree 2.2.1 results; no native programs run in this suite.
test("tree directory-only pruning retains empty directories and directory symlinks", async t => {
  const { fs, run } = await fixture(t);
  for (const directory of ["r/empty", "r/sub/deep/empty", "r/cache"]) {
    await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
  }
  for (const [name, content] of Object.entries({
    "Z.txt": "Z", "a.TXT": "AA", "a2.txt": "two", "a10.txt": "ten", "a01.txt": "zeroone",
    ".hidden": "hidden", "sub/one.ts": "1", "sub/two.js": "22", "sub/deep/end.ts": "333",
    "cache/c.tmp": "tmp", "sp ace": "space", "a&b<q>": "xml", "é.txt": "utf8", "界": "wide",
  })) await writeFuseFile(fs, `/work/r/${name}`, new TextEncoder().encode(content));
  await symlinkFusePath(fs, "sub", "/work/r/linkdir");
  const directories = "r\n|-- cache\n|-- empty\n|-- linkdir -> sub\n`-- sub\n    `-- deep\n        `-- empty\n\n7 directories\n";
  for (const [args, stdout] of [
    [["-d"], directories],
    [["--prune", "-d"], directories],
    [["-d", "--prune"], directories],
    [["--prune", "-d", "-I", "empty"], "r\n|-- cache\n|-- linkdir -> sub\n`-- sub\n    `-- deep\n\n5 directories\n"],
    [["--prune", "-P", "*.ts"], "r\n`-- sub\n    |-- deep\n    |   `-- end.ts\n    `-- one.ts\n\n3 directories, 2 files\n"],
  ] as const) await t.test(args.join(" "), async () => {
    assert.deepEqual(await run([...args, "r"], {}, { LC_ALL: "C", TZ: "UTC0" }), {
      exitCode: 0, stderr: "", stdout,
    });
  });
});

test("tree CLI globstar-slash patterns require a slash when matching basenames", async t => {
  const { fs, run } = await fixture(t);
  for (const directory of ["r/empty", "r/sub"]) await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
  for (const [name, content] of [["a.txt", "a"], ["b.js", "bbbb"], ["z.txt", "zz"], ["sub/c.txt", "cc"]] as const) {
    await writeFuseFile(fs, `/work/r/${name}`, new TextEncoder().encode(content));
  }
  const directories = "r\n|-- empty\n`-- sub\n\n3 directories, 0 files\n";
  const all = "r\n|-- a.txt\n|-- b.js\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 4 files\n";
  const text = "r\n|-- a.txt\n|-- empty\n|-- sub\n|   `-- c.txt\n`-- z.txt\n\n3 directories, 3 files\n";
  const javascript = "r\n|-- b.js\n|-- empty\n`-- sub\n\n3 directories, 1 file\n";
  for (const [flag, pattern, stdout] of [
    ["-P", "**/*.txt", directories], ["-I", "**/*.txt", all],
    ["-P", "**/a.txt", directories], ["-I", "**/a.txt", all],
    ["-P", "*.txt", text], ["-I", "*.txt", javascript],
    ["-P", "**/*.txt|*.js", javascript], ["-I", "**/*.js|*.txt", javascript],
  ] as const) await t.test(`${flag} ${pattern}`, async () => {
    assert.deepEqual(await run([flag, pattern, "r"], {}, { LC_ALL: "C", TZ: "UTC0" }), {
      exitCode: 0, stderr: "", stdout,
    });
  });
  await t.test("gitignore still matches zero or more directories", async () => {
    await writeFuseFile(fs, "/work/r/.gitignore", new TextEncoder().encode("**/*.txt\n"));
    assert.deepEqual(await run(["--gitignore", "r"], {}, { LC_ALL: "C", TZ: "UTC0" }), {
      exitCode: 0, stderr: "", stdout: javascript,
    });
  });
});

test("tree retains basename selection and accepts path/globstar syntax", async t => {
  const { run } = await fixture(t);
  for (const pattern of ["*.ts", "**.ts"]) {
    assert.deepEqual(await run(["-i", "--noreport", "-P", pattern]), {
      exitCode: 0, stderr: "", stdout: ".\na.ts\ncache\ndocs\nempty\nnested\ncache\nsrc\na.ts\ndeep\nb.ts\n",
    });
  }
  assert.deepEqual(await run(["-i", "--noreport", "-P", "src/**/*.ts"]), {
    exitCode: 0, stderr: "", stdout: ".\ncache\ndocs\nempty\nnested\ncache\nsrc\ndeep\n",
  });
});

test("tree directory-only exclusion does not exclude files with that name", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/work/src/cache", new Uint8Array());
  assert.deepEqual(await run(["-i", "--noreport", "-I", "cache/"]), {
    exitCode: 0, stderr: "", stdout: ".\nREADME.TXT\na.ts\ndocs\nreadme.md\nempty\nliteral*\nnested\nsrc\na.ts\ncache\ndeep\nb.ts\nno.txt\n",
  });
});

test("tree prunes filtered directories and folds patterns regardless of argument order", async t => {
  const { run } = await fixture(t);
  for (const args of [["-P", "*.TS", "--ignore-case"], ["--ignore-case", "-P", "*.TS"]]) {
    assert.deepEqual(await run(["--charset=ASCII", "--prune", ...args]), {
      exitCode: 0, stderr: "", stdout: ".\n|-- a.ts\n`-- src\n    |-- a.ts\n    `-- deep\n        `-- b.ts\n\n3 directories, 3 files\n",
    });
  }
  assert.deepEqual(await run(["-Ji", "--prune", "-P", "missing"]), {
    exitCode: 0, stderr: "", stdout: '[{"type":"directory","name":"."},{"type":"report","directories":0,"files":0}]\n',
  });
});

test("tree matchdirs selects directory contents and retains matching empty directories", async t => {
  const { run } = await fixture(t);
  assert.deepEqual(await run(["-i", "--noreport", "--matchdirs", "--prune", "-P", "src/|empty/"]), {
    exitCode: 0, stderr: "", stdout: ".\nempty\nsrc\na.ts\nno.txt\n",
  });
  assert.deepEqual(await run(["-i", "--noreport", "--matchdirs", "--prune", "-P", "src/**/"]), {
    exitCode: 0, stderr: "", stdout: ".\nsrc\ndeep\nb.ts\n",
  });
  assert.deepEqual(await run(["-i", "--noreport", "--matchdirs", "--prune", "-P", "**/src/|src/**/deep/"]), {
    exitCode: 0, stderr: "", stdout: ".\nsrc\na.ts\ndeep\nb.ts\nno.txt\n",
  });
});

test("tree globstar matches nested and zero-component paths with bounded work", async t => {
  const { context } = await fixture(t);
  const budget = new WalkBudget(context, settings({}));
  for (const [pattern, name, expected] of [
    ["src/**/*.ts", "src/a.ts", true], ["src/**/*.ts", "src/deep/b.ts", true],
    ["src/*.ts", "src/deep/b.ts", false], ["src/?/a", "src/x/a", true],
    ["[^x]*|literal\\*", "literal*", true], ["cache/", "cache", false],
  ] as const) assert.equal(matches(compile(pattern, budget), new TextEncoder().encode(name), budget), expected, `${pattern}: ${name}`);
  const limited = new WalkBudget(context, settings({ limits: { maxSteps: 100 } }));
  assert.throws(() => matches(compile("**a**a**a", limited), new TextEncoder().encode("a".repeat(100)), limited), /work limit/);
});

test("tree reads nested gitignore rules, negations, anchors and directory globstars", async t => {
  const { fs, run } = await fixture(t);
  const rules = new TextEncoder().encode("# ignored\ncache/\n*.ts\n!a.ts\n/docs/\nsrc/**/no.txt\nliteral\\*\n");
  await writeFuseFile(fs, "/work/.gitignore", rules);
  await writeFuseFile(fs, "/work/src/.gitignore", new TextEncoder().encode("deep/\n"));
  assert.deepEqual(await run(["-i", "--noreport", "--gitignore"]), {
    exitCode: 0, stderr: "", stdout: ".\nREADME.TXT\na.ts\nempty\nnested\nsrc\na.ts\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/work/.gitignore"), rules);
});

test("tree explicit gitfile and virtual GIT_DIR exclude are scoped per root", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/rules", new TextEncoder().encode("*.ts\ncache/\n"));
  await mkdirFusePath(fs, "/git/info", { recursive: true });
  await writeFuseFile(fs, "/git/info/exclude", new TextEncoder().encode("*.TXT\n"));
  assert.deepEqual(await run(["-i", "--noreport", "--gitfile=/rules", "--prune"], {}, { GIT_DIR: "/git" }), {
    exitCode: 0, stderr: "", stdout: ".\ndocs\nreadme.md\nliteral*\nsrc\nno.txt\n",
  });
  for (const args of [["--gitfile", "/missing"], ["-Ji", "--gitfile", "/missing"]]) {
    const missing = await run(args);
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "");
    assert.match(missing.stderr, /gitignore/);
  }
});

test("tree info comments use scoped patterns and are escaped in text and JSON", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/work/.info", new TextEncoder().encode("# comment\na.ts\n\tTop source\nREADME.TXT\n\tRead me\n\tSecond line\n"));
  assert.deepEqual(await run(["--info", "--charset=ASCII", "--prune", "-P", "a.ts|README.TXT", "-L1", "--noreport"]), {
    exitCode: 0, stderr: "", stdout: ".\n|-- README.TXT\n|    [ Read me\n|    [ Second line\n`-- a.ts\n     [ Top source\n",
  });
  const result = await run(["--info", "-Ji", "--prune", "-P", "a.ts|README.TXT", "--noreport"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout)[0].contents, [
    { type: "file", name: "README.TXT", info: "Read me\nSecond line" },
    { type: "file", name: "a.ts", info: "Top source" },
    { type: "directory", name: "src", contents: [{ type: "file", name: "a.ts" }] },
  ]);
});

test("tree filter metadata and pruning retain resource and symlink boundaries", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/work/.gitignore", new TextEncoder().encode("x".repeat(4000)));
  await assert.rejects(run(["--gitignore"], { limits: { maxMetadataBytes: 1000 } }), /metadata limit|EFBIG/);
  await symlinkFusePath(fs, ".", "/work/cycle");
  assert.equal((await run(["--prune", "-l", "-I", "cache/"])).exitCode, 0);
  await assert.rejects(run(["--prune"], { limits: { maxEntries: 3 } }), /entry limit/);
});

test("tree sync evaluator defers directory and escaped patterns to the portable command", () => {
  const inspect = () => ({ type: "directory" as const, size: 0, children: [] });
  for (const pattern of ["cache/", "src/**/*.ts", "[ab]*", "literal\\*"]) {
    assert.equal(evalSyncTree(["-I", pattern], "/", inspect), undefined);
  }
});

test("tree nested info and ignore scopes do not leak across siblings or operands", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/work/.info", new TextEncoder().encode("src/**/*.ts\n\tSource\n"));
  await writeFuseFile(fs, "/work/src/deep/.info", new TextEncoder().encode("*.ts\n\tNested\n\t\u001b[31munsafe\n"));
  await writeFuseFile(fs, "/work/src/.gitignore", new TextEncoder().encode("a.ts\n"));
  const result = await run(["--info", "--gitignore", "--prune", "-P", "*.ts", "-Ji", ".", "docs"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [
    { type: "directory", name: ".", contents: [
      { type: "file", name: "a.ts" },
      { type: "directory", name: "src", contents: [
        { type: "directory", name: "deep", contents: [{ type: "file", name: "b.ts", info: "Nested\n\u001b[31munsafe" }] },
      ] },
    ] },
    { type: "directory", name: "docs" },
    { type: "report", directories: 3, files: 2 },
  ]);
  const text = await run(["--info", "--prune", "-P", "b.ts", "--charset=UTF-8"]);
  assert.equal(text.exitCode, 0, text.stderr);
  assert.ok(text.stdout.includes("Nested"));
  assert.ok(!text.stdout.includes("\u001b"), "comments must not inject terminal controls");
});

test("tree explicit infofile, parent lookup, hidden files and bounded output", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/notes", new TextEncoder().encode("src/*.ts\n\tSource\n"));
  await writeFuseFile(fs, "/work/.gitignore", new TextEncoder().encode("no.txt\n"));
  await writeFuseFile(fs, "/work/.hidden.ts", new Uint8Array());
  const result = await run(["--gitignore", "--infofile", "/notes", "-Ji", "src", "--noreport"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout)[0].contents, [
    { type: "file", name: "a.ts", info: "Source" },
    { type: "directory", name: "deep", contents: [{ type: "file", name: "b.ts" }] },
  ]);
  const hidden = await run(["-ai", "--noreport", "--prune", "-P", ".hidden.ts"]);
  assert.deepEqual(hidden, { exitCode: 0, stderr: "", stdout: ".\n.hidden.ts\n" });
  await assert.rejects(run(["--infofile=/notes"], { limits: { maxOutputBytes: 8 } }), /output limit/);
});

test("tree globstar directory alternatives retain their directory-only suffix", async t => {
  const { context, run } = await fixture(t);
  const budget = new WalkBudget(context, settings({}));
  const pattern = compile("**/|*.ts", budget);
  assert.equal(matches(pattern, new TextEncoder().encode("src"), budget, true), true);
  assert.equal(matches(pattern, new TextEncoder().encode("notes.txt"), budget, false), false);
  assert.deepEqual(await run(["-i", "--noreport", "-I", "**/|*.ts"]), {
    exitCode: 0, stderr: "", stdout: ".\nREADME.TXT\nliteral*\n",
  });
});

test("tree info comments remain escaped in XML attributes and HTML tooltips", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/work/.info", new TextEncoder().encode('a.ts\n\tSource <file> & "entry"\n'));
  const xml = await run(["--info", "--prune", "-P", "a.ts", "-Xi", "--noreport"]);
  assert.equal(xml.exitCode, 0, xml.stderr);
  assert.ok(xml.stdout.includes('info="Source &lt;file&gt; &amp; &quot;entry&quot;"'), xml.stdout);
  const html = await run(["--info", "--prune", "-P", "a.ts", "-H", "https://example.test", "--noreport"]);
  assert.equal(html.exitCode, 0, html.stderr);
  assert.ok(html.stdout.includes('title="Source &lt;file&gt; &amp; &quot;entry&quot;"'), html.stdout);
});

test("tree explicit gitfile anchors at the operand while infofile matches its displayed path", async t => {
  const { fs, run } = await fixture(t);
  await writeFuseFile(fs, "/rules", new TextEncoder().encode("/src/**/*.ts\n"));
  await writeFuseFile(fs, "/notes", new TextEncoder().encode("./src/no.txt\n\tPlain text\n"));
  const result = await run(["--gitfile=/rules", "--infofile=/notes", "--prune", "-Ji", "--noreport", "."]);
  assert.equal(result.exitCode, 0, result.stderr);
  const src = JSON.parse(result.stdout)[0].contents.find((entry: { name: string }) => entry.name === "src");
  assert.deepEqual(src, { type: "directory", name: "src", contents: [{ type: "file", name: "no.txt", info: "Plain text" }] });
});

test("tree explicit infofile matches recorded path scopes and preserves local info", async t => {
  const { fs, run } = await fixture(t);
  await mkdirFusePath(fs, "/work/r/empty", { recursive: true });
  await writeFuseFile(fs, "/work/r/a.txt", new TextEncoder().encode("a"));
  await writeFuseFile(fs, "/work/r/b.js", new TextEncoder().encode("b"));
  // Recorded tree 2.2.1 output, LC_ALL=C and TZ=UTC0.
  for (const [pattern, operand, note] of [
    ["r/a.txt", "r", true],
    ["a.txt", "r", false],
    ["*.txt", "r", false],
    ["r/*.txt", "r", true],
    ["r/a.txt", "./r", false],
    ["./r/a.txt", "./r", true],
    ["r/bogus.txt", "r", false],
  ] as const) await t.test(`${pattern} with ${operand}`, async () => {
    await writeFuseFile(fs, "/work/info", new TextEncoder().encode(`${pattern}\n\tnote\n`));
    for (const args of [["--infofile=info"], ["--infofile", "info"]]) {
      assert.deepEqual(await run([...args, operand], {}, { LC_ALL: "C", TZ: "UTC0" }), {
        exitCode: 0, stderr: "",
        stdout: `${operand}\n|-- a.txt\n${note ? "|    [ note\n" : ""}|-- b.js\n\`-- empty\n\n2 directories, 2 files\n`,
      });
    }
  });
  await writeFuseFile(fs, "/work/info", new TextEncoder().encode("r/a.txt\n\texplicit\n"));
  await writeFuseFile(fs, "/work/r/.info", new TextEncoder().encode("a.txt\n\tlocal\n"));
  for (const args of [["--info"], ["--infofile=info"]]) {
    assert.deepEqual(await run([...args, "r"], {}, { LC_ALL: "C", TZ: "UTC0" }), {
      exitCode: 0, stderr: "",
      stdout: "r\n|-- a.txt\n|    [ local\n|-- b.js\n`-- empty\n\n2 directories, 2 files\n",
    });
  }
});
