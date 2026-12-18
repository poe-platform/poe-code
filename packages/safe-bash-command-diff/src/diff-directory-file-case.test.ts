import assert from "node:assert/strict";
import test from "node:test";
import { renameFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { filesystem, run } from "./helpers.test-support.js";

for (const reverse of [false, true]) for (const reportSame of [false, true]) {
  test(`directory/file filename folding: reverse=${reverse}, reportSame=${reportSame}`, async () => {
    const result = await run("diff", ["--ignore-file-name-case", ...(reportSame ? ["-s"] : []),
      ...(reverse ? ["a", "left"] : ["left", "a"])], { files: { "left/A": "same\n", a: "same\n" } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, reportSame
      ? `Files ${reverse ? "a and left/A" : "left/A and a"} are identical\n` : "", ""]);
  });
}

for (const option of ["--from-file", "--to-file"]) for (const directoryBase of [false, true]) {
  test(`${option} folds directory/file basenames: directoryBase=${directoryBase}`, async () => {
    const result = await run("diff", ["-s", "--ignore-file-name-case", `${option}=${directoryBase ? "left" : "a"}`,
      ...(directoryBase ? ["a", "b"] : ["left", "right"])], {
      files: { "left/A": "same\n", "left/B": "same\n", "right/A": "same\n", a: "same\n", b: "same\n" },
    });
    const pairs = directoryBase ? [["left/A", "a"], ["left/B", "b"]] : [["a", "left/A"], ["a", "right/A"]];
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0,
      pairs.map(pair => `Files ${(option === "--to-file" ? pair.reverse() : pair).join(" and ")} are identical\n`).join(""), ""]);
  });
}

test("exact directory/file match takes priority without scanning the directory", async t => {
  const fs = await filesystem({ "left/FOO": "wrong\n", "left/foo": "same\n", foo: "same\n" });
  t.mock.method(fs, "opendir", async () => assert.fail("exact match must not scan"));
  const result = await run("diff", ["-s", "--ignore-file-name-case", "left", "foo"], { fs });
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Files left/foo and foo are identical\n", ""]);
});

// GNU diffutils 3.10 chooses the first folded spelling in directory iteration order.
for (const names of [["Foo", "FOO"], ["FOO", "Foo"]]) {
  test(`folded collisions preserve directory order: ${names.join(",")}`, async t => {
    const fs = await filesystem({ "left/Foo": "same\n", "left/FOO": "same\n", foo: "same\n" });
    const readdir = fs.readdir;
    t.mock.method(fs, "readdir", async (...args: Parameters<typeof readdir>) => {
      const page = await readdir(...args);
      return { ...page, entries: page.entries.map((entry, index) => ({ ...entry, name: Buffer.from(names[index]!) })) };
    });
    const result = await run("diff", ["-s", "--ignore-file-name-case", "left", "foo"], { fs });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `Files left/${names[0]} and foo are identical\n`, ""]);
  });
}

for (const flags of [[], ["--no-ignore-file-name-case"]]) {
  test(`missing counterpart keeps requested spelling: ${flags.join(" ")}`, async () => {
    const result = await run("diff", ["--ignore-file-name-case", ...flags, "left", "a"], {
      files: { [flags.length ? "left/A" : "left/b"]: "same\n", a: "same\n" },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "", "diff: left/a: No such file or directory\n"]);
  });
}

for (const failure of ["none", "files", "work", "cancel"] as const) {
  test(`folded lookup bounds iteration and releases its directory: ${failure}`, async t => {
    const fs = await filesystem({ "left/A": "same\n", a: "same\n", b: "same\n" });
    const controller = new AbortController();
    let active = 0, opened = 0, closed = 0, pages = 0, fileOpens = 0;
    const { opendir, releasedir, open } = fs;
    t.mock.method(fs, "opendir", async (...args: Parameters<typeof opendir>) => {
      const handle = await opendir(...args); active++; opened++; return handle;
    });
    t.mock.method(fs, "releasedir", async (...args: Parameters<typeof releasedir>) => {
      active--; closed++; return releasedir(...args);
    });
    t.mock.method(fs, "readdir", async (...args: Parameters<typeof fs.readdir>) => {
      pages++;
      assert.ok(args[3] > 0 && args[3] <= 256);
      if (failure === "cancel") controller.abort(new Error("cancel folded lookup"));
      const count = failure === "none" ? args[3] : 1;
      return { entries: Array.from({ length: count }, (_, index) => ({
        name: Buffer.from(failure === "none" && index === 0 ? "A" : "x".repeat(200)),
        type: "file" as const, nextOffset: args[2] + BigInt(index + 1),
      })), eof: false };
    });
    t.mock.method(fs, "open", async (...args: Parameters<typeof open>) => {
      assert.equal(active, 0, "directory resources must retire before file acquisition");
      fileOpens++; return open(...args);
    });
    fs.createAnonymous = async () => assert.fail("lookup must not buffer the directory in storage");
    const execution = run("diff", ["--ignore-file-name-case", "--from-file=left", "a", ...(failure === "files" ? ["b"] : [])], {
      fs, signal: controller.signal, options: failure === "files" ? { maxFiles: 3 } : failure === "work" ? { maxWork: 128 } : {},
    });
    if (failure === "cancel") await assert.rejects(execution, error => error === controller.signal.reason);
    else {
      const result = await execution;
      assert.equal(result.exitCode, failure === "none" ? 0 : 2, result.stderr);
      assert.equal(result.stdout, "");
      if (failure === "files") assert.match(result.stderr, /EFBIG|file\/entry limit/u);
      if (failure === "work") assert.match(result.stderr, /work limit exceeded/u);
    }
    assert.equal(opened, 1); assert.equal(closed, opened); assert.equal(active, 0);
    assert.equal(pages, failure === "files" ? 2 : 1);
    assert.equal(fileOpens > 0, failure === "none");
  });
}

for (const acquisition of [false, true]) {
  test(`folded file retains inspected identity during ${acquisition ? "open" : "read"}`, async t => {
    const fs = await filesystem({ "left/A": "same\n", a: "same\n", "private/A": "SECRET\n" });
    let swapped = false;
    const method = acquisition ? "open" : "read", original = fs[method];
    t.mock.method(fs, method, async (...args: Parameters<typeof original>) => {
      if (!swapped) {
        swapped = true;
        await renameFusePath(fs, "/work/left", "/work/retired");
        await symlinkFusePath(fs, "/work/private", "/work/left");
      }
      return Reflect.apply(original, fs, args);
    });
    const result = await run("diff", ["--ignore-file-name-case", "left", "a"], { fs });
    assert.equal(swapped, true);
    assert.equal(result.stdout.includes("SECRET"), false);
    assert.equal(result.exitCode, acquisition ? 2 : 0, result.stderr);
  });
}
