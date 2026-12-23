import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource } from "safe-bash-contracts";
import { createJoinCommand } from "./index.js";

for (const denial of ["none", "persistent", "once"] as const) {
  test(`join retires a denied output batch (${denial})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const encoder = new TextEncoder();
    await writeFuseFile(fs, "/left", encoder.encode("000 2é\n001 2é\n003 2é\n"));
    await writeFuseFile(fs, "/right", encoder.encode("000 1é\n002 1é\n003 1é"));
    let live = 0, denied = 0, stdout = "", stderr = "";
    const result = await createJoinCommand().execute({
      command: "join", args: ["-a1", "-a2", "-o", "auto", "-e", "NA", "left", "right"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(size) {
        if (stdout && size === 22 && denial !== "none" && (denial === "persistent" || denied === 0)) {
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
    assert.equal(stdout, denial === "none" ? "000 2é 1é\n001 2é NA\n002 NA 1é\n003 2é 1é\n" : "000 2é 1é\n");
    assert.equal(stderr, denial === "none" ? "" : "join: ENOMEM: not enough memory\n");
    assert.equal(live, 0);
  });
}
