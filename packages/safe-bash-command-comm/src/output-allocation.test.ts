import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource } from "safe-bash-contracts";
import { createCommCommand } from "./index.js";

for (const denial of ["none", "persistent", "once"] as const) {
  test(`comm retires a denied output batch (${denial})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const encoder = new TextEncoder();
    await writeFuseFile(fs, "/left", encoder.encode("000 1é\n002 1é\n003 1é\n"));
    await writeFuseFile(fs, "/right", encoder.encode("000 2é\n001 2é\n003 2é"));
    let live = 0, denied = 0, stdout = "", stderr = "";
    const result = await createCommCommand().execute({
      command: "comm", args: ["left", "right"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(size) {
        if (live + size > (denial === "none" ? 16449 : 16448) && (denial !== "once" || denied === 0)) {
          denied++;
          throw new FsError("ENOMEM");
        }
        live += size;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= size; };
      } },
    });
    assert.equal(result.exitCode, denial === "none" ? 0 : 1);
    assert.equal(denied, denial === "none" ? 0 : 1);
    // Recorded GNU coreutils output; failed copies preserve only the first row.
    assert.equal(stdout, denial === "none" ? "000 1é\n\t000 2é\n\t001 2é\n002 1é\n003 1é\n\t003 2é\n" : "000 1é\n");
    assert.equal(stderr, denial === "none" ? "" : "comm: ENOMEM: not enough memory\n");
    assert.equal(live, 0);
  });
}
