import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { createPrintfCommands } from "safe-bash-command-printf";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const [sort, expected] of [
  ["", ["a.log", "b space.log", "c.log"]],
  ["-name", ["c.log", "b space.log", "a.log"]],
  ["size", ["b space.log", "c.log", "a.log"]],
  ["-size", ["a.log", "c.log", "b space.log"]],
  ["+size", ["b space.log", "c.log", "a.log"]],
  ["-", ["c.log", "b space.log", "a.log"]],
  ["-invalid", ["a.log", "b space.log", "c.log"]],
] as const) {
  for (const pattern of ["*.log", "./*.log", "**/*.log"]) {
    test(`GLOBSORT=${sort} orders ${pattern} script arguments`, async () => {
      const { fs, shell } = setup({ env: { LC_ALL: "C" } });
      await writeFuseFile(fs, "/a.log", new TextEncoder().encode("1234"));
      await writeFuseFile(fs, "/b space.log", new TextEncoder().encode("3"));
      await writeFuseFile(fs, "/c.log", new TextEncoder().encode("12"));
      try {
        const result = await shell.exec(`${pattern.includes("**") ? "shopt -s globstar; " : ""}GLOBSORT='${sort}'; set -- ${pattern}; args "$@"`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), expected.map(name => pattern.startsWith("./") ? `./${name}` : name));
      } finally { await shell.dispose(); }
    });
  }
}

test("GLOBSORT size follows symlinks and breaks ties by name", async () => {
  const { fs, shell } = setup({ env: { LC_ALL: "C" } });
  await writeFuseFile(fs, "/a.log", new TextEncoder().encode("1234"));
  await writeFuseFile(fs, "/b space.log", new TextEncoder().encode("3"));
  await writeFuseFile(fs, "/c.log", new TextEncoder().encode("12"));
  await writeFuseFile(fs, "/d.log", new TextEncoder().encode("12"));
  await symlinkFusePath(fs, "a.log", "/e.log");
  await symlinkFusePath(fs, "missing", "/f.log");
  try {
    const expected = ["f.log", "b space.log", "c.log", "d.log", "a.log", "e.log"];
    for (const sort of ["size", "-size"]) {
      const result = await shell.exec(`GLOBSORT=${sort}; args *.log`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), sort === "size" ? expected : [...expected].reverse());
    }
  } finally { await shell.dispose(); }
});

test("GLOBSORT changes take effect for repeated function glob words", async () => {
  const { fs, shell } = setup();
  await writeFuseFile(fs, "/a.log", new TextEncoder().encode("12"));
  await writeFuseFile(fs, "/b.log", new TextEncoder().encode("1"));
  try {
    const result = await shell.exec('f() { args *.log; }; f; GLOBSORT=size; f; unset GLOBSORT; f');
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, '["a.log","b.log"]["b.log","a.log"]["a.log","b.log"]');
  } finally { await shell.dispose(); }
});

for (const options of ["", "shopt -s nocaseglob; ", "shopt -s globstar; "]) {
  test(`pathname expansion preserves literal directory separators (${options || "default"})`, async () => {
    const { fs, shell } = setup({ cwd: "/group", env: { LC_ALL: "C" } });
    await mkdirFusePath(fs, "/group/sub", { recursive: true });
    await writeFuseFile(fs, "/group/item one", new Uint8Array());
    await writeFuseFile(fs, "/group/sub/item two", new Uint8Array());
    try {
      const absolute = await shell.exec(`${options}args ///g*//item*`);
      assert.equal(absolute.exitCode, 0);
      assert.equal(absolute.stderr, "");
      assert.deepEqual(JSON.parse(absolute.stdout), ["///group/item one"]);
      const result = await shell.exec(`${options}cd /; dir=group/; args "$dir"/item* group///item* group//sub///item* ///group//item* .//group///item*; dir=group; args "$dir"/item* g*//item* group//s*///item* g*//sub///item* group///missing*`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, JSON.stringify([
        "group//item one", "group///item one", "group//sub///item two",
        "///group//item one", ".//group///item one",
      ]) + JSON.stringify([
        "group/item one", "group/item one", "group//sub/item two",
        "group/sub/item two", "group///missing*",
      ]));
    } finally { await shell.dispose(); }
  });
}

for (const globstar of [false, true]) {
  test(`pathname expansion preserves dangling links (globstar=${globstar})`, async () => {
    const { fs, shell } = setup();
    await symlinkFusePath(fs, "/missing", "/broken_link");
    await mkdirFusePath(fs, "/directory");
    await symlinkFusePath(fs, "/directory", "/dir_link");
    try {
      const prefix = globstar ? "shopt -s globstar; " : "";
      const pattern = globstar ? "**/" : "";
      const result = await shell.exec(`${prefix}args ${pattern}broken* ${pattern}broken*/ ${pattern}dir*/`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), ["broken_link", `${pattern}broken*/`, "dir_link/", "directory/"]);
    } finally { await shell.dispose(); }
  });

  for (const prefix of ["./", "../", "./../"]) {
    test(`nocaseglob preserves ${prefix} (globstar=${globstar})`, async () => {
      const { fs, shell } = setup({ cwd: "/work" });
      await mkdirFusePath(fs, "/work/sub", { recursive: true });
      await mkdirFusePath(fs, "/sub");
      await writeFuseFile(fs, "/work/sub/Hello.TXT", new Uint8Array());
      await writeFuseFile(fs, "/sub/Hello.TXT", new Uint8Array());
      try {
        const pattern = `${prefix}${globstar ? "**/" : "S*B/"}*.txt`;
        const result = await shell.exec(`shopt -s nocaseglob ${globstar ? "globstar" : ""}; args ${pattern}`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        const expected = [`${prefix}sub/Hello.TXT`];
        if (globstar && prefix !== "./") expected.push(`${prefix}work/sub/Hello.TXT`);
        assert.deepEqual(JSON.parse(result.stdout), expected);
      } finally { await shell.dispose(); }
    });
  }

  for (const wildcard of ["*", "?ile", "[f]ile"]) {
    test(`escaped backslash before ${wildcard} (globstar=${globstar})`, async () => {
      const { fs, shell } = setup();
      await writeFuseFile(fs, "/bs\\file", new Uint8Array());
      try {
        const prefix = globstar ? "**/" : "";
        const result = await shell.exec(`${globstar ? "shopt -s globstar; " : ""}args ${prefix}bs\\\\${wildcard} ${prefix}'bs\\'${wildcard} '${prefix}bs\\${wildcard}' ${prefix}bs\\\\\\*`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), ["bs\\file", "bs\\file", `${prefix}bs\\${wildcard}`, `${prefix}bs\\*`]);
      } finally { await shell.dispose(); }
    });
  }
}

// GNU Bash 5.2.21, LC_ALL=C: literal segments remain case sensitive.
for (const [pattern, expected] of [
  ["DIR/*", "<>\n"],
  ["*/X", "<>\n"],
  ["DIR/**/*", "<>\n"],
  ["**/X", "<>\n"],
  ["D*/X", "<>\n"],
  ["D*/[X]", "<dir/x>\n"],
  ["**/[X]", "<dir/x>\n"],
  ["@(DIR)/*", "<dir/sub>\n<dir/x>\n"],
] as const) {
  test(`nocaseglob only folds patterned segments in ${pattern}`, async () => {
    const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
    await mkdirFusePath(fs, "/work/dir/sub", { recursive: true });
    for (const command of createPrintfCommands()) shell.commands.register(command);
    const original = new TextEncoder().encode("unchanged");
    await writeFuseFile(fs, "/work/dir/x", original);
    try {
      const options = `shopt -s nocaseglob nullglob globstar extglob; pattern='${pattern}';`;
      const result = await shell.exec(`${options} printf '<%s>\\n' $pattern`);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
      const mutation = await shell.exec(`${options} for file in $pattern; do if [[ -f "$file" ]]; then printf changed > "$file"; fi; done`);
      assert.equal(mutation.exitCode, 0);
      assert.equal(mutation.stderr, "");
      assert.deepEqual(await readFuseFile(fs, "/work/dir/x"), expected === "<>\n" ? original : new TextEncoder().encode("changed"));
    } finally { await shell.dispose(); }
  });
}


test("terminal wildcard lookup cost is independent of the number of listed matches", async context => {
  const cwd = "/a/b/c/d";
  const { fs, shell } = setup({ cwd, env: { LC_ALL: "C" } });
  await mkdirFusePath(fs, cwd, { recursive: true });
  const names = Array.from({ length: 100 }, (_, index) => `f${index}`);
  for (const name of names) await writeFuseFile(fs, `${cwd}/${name}`, new Uint8Array());
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  const readdir = context.mock.method(fs, "readdir");
  const releasedir = context.mock.method(fs, "releasedir");
  try {
    const result = await shell.exec("args f*");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), names.sort());
    assert.equal(readdir.mock.callCount(), 1);
    assert.equal(releasedir.mock.callCount(), 1);
    assert.equal(lookup.mock.callCount(), 8);
    assert.equal(forget.mock.callCount(), lookup.mock.callCount());
  } finally { await shell.dispose(); }
});

test("literal suffixes after wildcards still require existing paths", async () => {
  const { fs, shell } = setup();
  await mkdirFusePath(fs, "/group-one");
  await mkdirFusePath(fs, "/group-two");
  await writeFuseFile(fs, "/group-one/item", new Uint8Array());
  try {
    const result = await shell.exec("args group-*/item group-*/missing group-*//item");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), ["group-one/item", "group-*/missing", "group-one/item"]);
  } finally { await shell.dispose(); }
});
