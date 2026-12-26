import assert from "node:assert/strict";
import test from "node:test";
import { FsError, createMemoryFuseFileSystem, linkFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { RustWasmBash } from "./index.js";

for (const external of [false, true]) {
  for (const alias of [false, true]) {
    test(`apply_patch preserves ${external ? "external" : "built-in"} storage identity (${alias ? "alias" : "distinct"})`, async () => {
      const bash = new RustWasmBash({forceNative: true, cwd: "/"});
      const fs = external ? createMemoryFuseFileSystem() : bash.fs;
      const paths = Array.from({length: 10}, (_, index) => `/file${index}`);
      let comparisons = 0;
      const view = external ? {...fs, sameInode: async (...args) => {
        comparisons++;
        return fs.sameInode(...args);
      }} : fs;
      try {
        for (const path of paths) await writeFuseFile(fs, path, new TextEncoder().encode("old\n"));
        if (alias) {
          await linkFusePath(fs, paths[0], "/zalias");
          paths.push("/zalias");
        }
        const stdin = `*** Begin Patch\n${paths.map(path => `*** Delete File: ${path}\n`).join("")}*** End Patch\n`;
        const result = await bash.exec("apply_patch", {fs: view, stdin});
        assert.equal(bash._companion, null);
        assert.equal(result.exitCode, Number(alias), result.stderr);
        assert.equal(result.stderr, alias ? "apply_patch: patch operations refer to the same backing entry\n" : "");
        assert.equal(result.stdout, alias ? "" : `Success. Updated the following files:\n${paths.map(path => `D ${path}\n`).join("")}`);
        if (external) assert.equal(comparisons, alias ? 46 : 45);
        for (const path of paths) {
          if (alias) assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "old\n");
          else await assert.rejects(statFusePath(fs, path), {code: "ENOENT"});
        }
      } finally {
        await bash.dispose();
        if (external) await fs.destroy();
      }
    });
  }
}

for (const outcome of ["unknown", "alias", "failure", "cancel"]) {
  test(`apply_patch keeps external sameInode ${outcome} behavior`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bash = new RustWasmBash({forceNative: true, cwd: "/"});
    let comparisons = 0;
    const view = {...fs, sameInode: async () => {
      comparisons++;
      if (outcome === "failure") throw new FsError("EIO", "identity failure");
      if (outcome === "cancel") throw new FsError("ECANCELED", "identity cancelled");
      return outcome === "alias" ? true : undefined;
    }};
    try {
      for (const path of ["/a", "/b"]) await writeFuseFile(fs, path, new TextEncoder().encode("old\n"));
      const result = await bash.exec("apply_patch", {fs: view,
        stdin: "*** Begin Patch\n*** Delete File: /a\n*** Delete File: /b\n*** End Patch\n"});
      assert.equal(bash._companion, null);
      assert.equal(comparisons, 1);
      assert.equal(result.exitCode, outcome === "unknown" ? 0 : 1, result.stderr);
      if (outcome === "unknown") {
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "Success. Updated the following files:\nD /a\nD /b\n");
        for (const path of ["/a", "/b"]) await assert.rejects(statFusePath(fs, path), {code: "ENOENT"});
      } else {
        assert.equal(result.stdout, "");
        assert.match(result.stderr, outcome === "alias" ? /same backing entry/ : outcome === "failure" ? /EIO:/ : /ECANCELED:/);
        for (const path of ["/a", "/b"]) assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "old\n");
      }
    } finally {
      await bash.dispose();
      await fs.destroy();
    }
  });
}
