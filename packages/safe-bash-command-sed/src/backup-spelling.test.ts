import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

// Compact GNU sed 4.9 recordings: final links expand, directory aliases retain
// their spelling, and repeated operands back up each successive input.
for (const [follow, files, spelling] of [
  [true, ["d/b"], "d/b"],
  [true, ["dlink/b"], "dlink/b"],
  [true, ["chainDir/b"], "chainDir/b"],
  [true, ["final"], "dlink/b"],
  [true, ["direct"], "d/b"],
  [true, ["dlink/b", "d/b"], "dlink/b"],
  [false, ["dlink/b"], "dlink/b"],
  [false, ["dlink/b", "d/b"], "dlink/b"],
] as const) for (const suffix of [".bak", "bak/*", "bak/*.orig"]) {
  test(`sed backup spelling: follow=${follow}, ${files.join(" ")}, ${suffix}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const directory of ["d", "bak/d", "bak/dlink", "bak/chainDir"]) {
        await mkdirFusePath(fs, `/work/${directory}`, { recursive: true });
      }
      const links = [["dlink", "d"], ["chainDir", "dlink"], ["final", "dlink/b"], ["direct", "d/b"]] as const;
      for (const [name, target] of links) await symlinkFusePath(fs, target, `/work/${name}`);
      const original = "draft\nsecond\n", edited = "Xdraft\nXsecond\n";
      await writeFuseFile(fs, "/work/d/b", Buffer.from(original), { mode: 0o640 });
      const values = createCommandArguments([`-i${suffix}`, ...(follow ? ["--follow-symlinks"] : []), "s/^/X/", ...files]);
      let stdout = "", stderr = "";
      const result = await createSedCommand().execute({
        command: "sed", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
        stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
      const repeated = files.length === 2;
      const expected: Record<string, string> = { "d/b": repeated ? "XXdraft\nXXsecond\n" : edited };
      if (suffix === ".bak") expected["d/b.bak"] = repeated ? edited : original;
      else {
        expected[suffix.replace("*", spelling)] = original;
        if (repeated) expected[suffix.replace("*", "d/b")] = edited;
      }
      const actual: Record<string, string> = {};
      for (const directory of ["d", "bak/d", "bak/dlink", "bak/chainDir"]) {
        for (const entry of await readFuseDirectory(fs, `/work/${directory}`)) {
          const path = `${directory}/${new TextDecoder().decode(entry.name)}`;
          actual[path] = Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString();
          assert.equal((await statFusePath(fs, `/work/${path}`)).mode! & 0o7777, 0o640);
        }
      }
      assert.deepEqual(actual, expected);
      for (const [name, target] of links) assert.equal(await readlinkFusePath(fs, `/work/${name}`), target);
    } finally { await fs.destroy(); }
  });
}
