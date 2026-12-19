import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError } from "../../src/contracts/index.js";
import { setup } from "./helpers.js";

for (const depth of [1, 16]) test(`GLOBIGNORE skips excluded literal suffix lookups at depth ${depth}`, async context => {
  const cwd = "/d".repeat(depth);
  const { fs, shell } = setup({ cwd, env: { LC_ALL: "C" } });
  await mkdirFusePath(fs, cwd, { recursive: true });
  const paths = Array.from({ length: 256 }, (_, index) => `p${index}/manifest.json`).sort();
  for (const path of paths) {
    await mkdirFusePath(fs, `${cwd}/${path.split("/")[0]}`);
    await writeFuseFile(fs, `${cwd}/${path}`, new Uint8Array());
  }
  const lookup = fs.lookup;
  let manifestLookups = 0;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (new TextDecoder().decode(args[1]) === "manifest.json") manifestLookups++;
    return lookup(...args);
  });
  try {
    for (const [ignore, expected] of [
      ["p1*/manifest.json", paths.filter(path => !path.startsWith("p1"))],
      ["*/manifest.json", []],
    ] as const) {
      manifestLookups = 0;
      const result = await shell.exec(`GLOBIGNORE='${ignore}'; shopt -s nullglob; args p*/manifest.json`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected);
      assert.equal(manifestLookups, expected.length, ignore);
    }
  } finally { await shell.dispose(); }
});

test("literal suffix exclusions use rendered paths and retain dotfiles and symlinks", async () => {
  const { fs, shell } = setup({ cwd: "/work", env: { LC_ALL: "C" } });
  await mkdirFusePath(fs, "/work/pdir/leaf", { recursive: true });
  await mkdirFusePath(fs, "/work/.hidden/leaf", { recursive: true });
  await mkdirFusePath(fs, "/work/pbroken");
  await symlinkFusePath(fs, "missing", "/work/pbroken/leaf");
  await symlinkFusePath(fs, "pdir", "/work/plink");
  try {
    for (const [ignore, pattern, expected] of [
      ["pdir", "p*/leaf", ["pbroken/leaf", "pdir/leaf", "plink/leaf"]],
      ["pdir/leaf", "*/leaf", [".hidden/leaf", "pbroken/leaf", "plink/leaf"]],
      ["pdir/leaf", "p*/leaf/", ["pdir/leaf/", "plink/leaf/"]],
      ["pdir/leaf/", "p*//leaf//", ["plink/leaf/"]],
      ["./pdir/leaf/", "./p*/leaf/", ["./plink/leaf/"]],
      ["/work/pdir/leaf/", "/work/p*/leaf/", ["/work/plink/leaf/"]],
    ] as const) {
      const result = await shell.exec(`GLOBIGNORE='${ignore}'; args ${pattern}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), expected, `${ignore}: ${pattern}`);
    }
  } finally { await shell.dispose(); }
});

for (const option of ["", "nullglob", "failglob"]) test(`excluded literal suffixes preserve ${option || "literal fallback"}`, async () => {
  const { fs, shell } = setup();
  await mkdirFusePath(fs, "/p0");
  await writeFuseFile(fs, "/p0/leaf", new Uint8Array());
  try {
    const result = await shell.exec(`GLOBIGNORE='*/leaf'; ${option ? `shopt -s ${option};` : ""} args p*/leaf`);
    assert.equal(result.exitCode, option === "failglob" ? 1 : 0);
    if (option === "failglob") {
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("no match: p*/leaf"));
    } else {
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), option === "nullglob" ? [] : ["p*/leaf"]);
    }
  } finally { await shell.dispose(); }
});

for (const failure of ["EACCES", "EIO", "cancel"] as const) test(`unexcluded literal suffixes preserve ${failure}`, async context => {
  const { fs, shell } = setup();
  await mkdirFusePath(fs, "/p0");
  const controller = new AbortController();
  const reason = { cancelled: "literal suffix" };
  const lookup = fs.lookup;
  context.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    if (new TextDecoder().decode(args[1]) === "leaf") {
      if (failure !== "cancel") throw new FsError(failure);
      controller.abort(reason);
    }
    return lookup(...args);
  });
  try {
    const pending = shell.exec("GLOBIGNORE='p1/leaf'; shopt -s nullglob; args p*/leaf", { signal: controller.signal });
    if (failure === "cancel") await assert.rejects(pending, error => error === reason);
    else {
      const result = await pending;
      assert.equal(result.exitCode, failure === "EIO" ? 1 : 0);
      assert.equal(result.stdout, failure === "EIO" ? "" : "[]");
      if (failure === "EIO") assert.ok(result.stderr.includes("EIO"));
      else assert.equal(result.stderr, "");
    }
  } finally { await shell.dispose(); }
});
