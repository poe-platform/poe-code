import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

test("shared brace prefixes match each directory once as suffix counts grow", async context => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  const names = new Set(Array.from({ length: 64 }, (_, index) => `project${String(index).padStart(3, "0")}`));
  for (const name of names) await mkdirFusePath(fs, `/work/${name}`, { recursive: true });
  for (let index = 1; index <= 32; index++) await writeFuseFile(fs, `/work/project023/file${index}`, new Uint8Array());
  let matches = 0;
  const codePointAt = String.prototype.codePointAt;
  context.mock.method(String.prototype, "codePointAt", function(this: string, offset: number) {
    if (offset === 0 && this !== "project023" && names.has(this)) matches++;
    return codePointAt.call(this, offset);
  });
  for (const pattern of ["proj*023", "@(proj*023)"]) {
    let baseline = 0;
    for (const count of [1, 8, 32]) {
      matches = 0;
      const result = await shell.exec(`shopt -s extglob\nargs ${pattern}/file{1..${count}}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), Array.from({ length: count }, (_, index) => `project023/file${index + 1}`));
      if (count === 1) baseline = matches;
      assert.ok(baseline >= names.size - 1);
      assert.equal(matches, baseline, `${pattern}, ${count} suffixes`);
    }
  }
});

test("shared matches distinguish listings, patterns and directory eligibility", async context => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  context.after(() => shell.dispose());
  for (const directory of ["a/project", "b/project", "b/second"]) {
    await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
    await writeFuseFile(fs, `/work/${directory}/file`, new Uint8Array());
  }
  await writeFuseFile(fs, "/work/a/plain", new Uint8Array());
  await writeFuseFile(fs, "/work/b/project/other", new Uint8Array());
  await symlinkFusePath(fs, "project", "/work/a/plink");
  const result = await shell.exec("args {b,a}/p*/{other,file,file} b/{p*,s*}/file a/p* a/p*/");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), [
    "b/project/other", "b/project/file", "b/project/file", "a/p*/other",
    "a/plink/file", "a/project/file", "a/plink/file", "a/project/file",
    "b/project/file", "b/second/file", "a/plain", "a/plink", "a/project", "a/plink/", "a/project/",
  ]);
});

test("shared prefix matches honor later hidden-file, case, locale and ignore settings", async context => {
  const { fs, shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  for (const name of ["proj", ".proj", "PROJ", "prój", "PRÓJ"]) {
    await mkdirFusePath(fs, `/${name}`);
    await writeFuseFile(fs, `/${name}/file`, new Uint8Array());
  }
  for (const [options, expected] of [
    ["", ["proj/file", "prój/file"]],
    ["shopt -s dotglob;", [".proj/file", "proj/file", "prój/file"]],
    ["shopt -s dotglob nocaseglob;", [".proj/file", "PROJ/file", "PRÓJ/file", "proj/file", "prój/file"]],
    ["shopt -s nocaseglob; GLOBIGNORE='PROJ/*';", [".proj/file", "PRÓJ/file", "prój/file"]],
    ["shopt -s nocaseglob; LC_ALL=C; GLOBIGNORE='PRÓJ/*';", [".proj/file", "PROJ/file", "proj/file", "prój/file"]],
  ] as const) {
    const result = await shell.exec(`${options} GLOBSORT=name; args *p*j/{file,file}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    // Locale collation can vary; each alternative must preserve the same ordering.
    const actual = JSON.parse(result.stdout) as string[];
    assert.deepEqual(actual.slice(0, expected.length).toSorted(), [...expected].toSorted());
    assert.deepEqual(actual.slice(expected.length), actual.slice(0, expected.length));
  }
});

for (const source of [
  "args p*/{file,$(grow; say file)}",
  "args p*/{file,${missing:-$(grow; say file)}}",
  "args p*/{file,file} $(grow) p*/{file,file}",
]) test(`prefix matches expire before filesystem substitutions: ${source}`, async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  await mkdirFusePath(fs, "/project");
  await writeFuseFile(fs, "/project/file", new Uint8Array());
  shell.register({ name: "grow", async execute() {
    await mkdirFusePath(fs, "/project-new");
    await writeFuseFile(fs, "/project-new/file", new Uint8Array());
    return { exitCode: 0 };
  } });
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), source.includes("$(grow)")
    ? ["project/file", "project/file", "project-new/file", "project/file", "project-new/file", "project/file"]
    : ["project/file", "project-new/file", "project/file"]);
});

test("prefix match retention stays bounded and releases memory before commands", async context => {
  const { fs, shell } = setup();
  context.after(() => shell.dispose());
  const names = Array.from({ length: 256 }, (_, index) => `project${index}`);
  for (const name of names) {
    await mkdirFusePath(fs, `/${name}`);
    await writeFuseFile(fs, `/${name}/file`, new Uint8Array());
  }
  shell.register({ name: "available", execute(command) {
    const release = command.memoryBudget!.reserve(256 * 1024);
    release();
    assert.equal(command.args.length, names.length * 32);
    return { exitCode: 0 };
  } });
  const result = await shell.exec("available p*{r,o}*{j,e}*{c,t}*/{file,file,file,file}", { limits: { maxMemoryBytes: 256 * 1024 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  await assert.rejects(shell.exec("args proj*/{file,file}", { limits: { maxExpansionFields: 300 } }), { limit: "maxExpansionFields" });
});
