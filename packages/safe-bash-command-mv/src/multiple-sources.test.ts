import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath } from "@poe-code/safe-fs/runtime-core";
import { fixture, run } from "./test-helpers.js";

for (const target of ["operand", "-t"]) {
  for (const flags of [[], ["-f"], ["-i"], ["-b"], ["--backup"], ["--backup=simple"], ["--backup=existing"], ["-nf"]]) {
    test(`mv ${flags.join(" ")} preserves colliding sources with ${target}`, async () => {
      const fs = await fixture({ "teamA/report": "alpha", "teamB/report": "beta", "teamB/other": "gamma" });
      await mkdirFusePath(fs, "/work/dest");
      const before = await statFusePath(fs, "/work/teamA/report");
      const sources = ["teamA/report", "teamB/report", "teamB/other"];
      const result = await run("mv", [...flags, ...(target === "-t" ? ["-t", "dest", ...sources] : [...sources, "dest"])], { fs, stdin: "y\n" });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, (flags.includes("-i") ? "mv: overwrite 'dest/report'? " : "")
        + "mv: will not overwrite just-created 'dest/report' with 'teamB/report'\n");
      assert.deepEqual((await readFuseDirectory(fs, "/work/teamA")).map(entry => Buffer.from(entry.name).toString()), []);
      assert.deepEqual((await readFuseDirectory(fs, "/work/teamB")).map(entry => Buffer.from(entry.name).toString()), ["report"]);
      assert.deepEqual((await readFuseDirectory(fs, "/work/dest")).map(entry => Buffer.from(entry.name).toString()).sort(), ["other", "report"]);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/report")).toString(), "alpha");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/teamB/report")).toString(), "beta");
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/other")).toString(), "gamma");
      const after = await statFusePath(fs, "/work/dest/report");
      assert.deepEqual([after.mode, after.mtimeNs, after.nlink], [before.mode, before.mtimeNs, before.nlink]);
    });
  }

  for (const flags of [["--backup=numbered"], ["-n"], ["-fn"], ["-i"]]) {
    test(`mv ${flags.join(" ")} retains collision exceptions with ${target}`, async () => {
      const fs = await fixture({ "teamA/report": "alpha", "teamB/report": "beta" });
      await mkdirFusePath(fs, "/work/dest");
      const sources = ["teamA/report", "teamB/report"];
      const result = await run("mv", [...flags, ...(target === "-t" ? ["-t", "dest", ...sources] : [...sources, "dest"])], { fs, stdin: "n\n" });
      const numbered = flags.includes("--backup=numbered");
      const interactive = flags.includes("-i");
      assert.equal(result.exitCode, interactive ? 1 : 0);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, interactive ? "mv: overwrite 'dest/report'? " : "");
      assert.deepEqual(await readFuseDirectory(fs, "/work/teamA"), []);
      assert.deepEqual((await readFuseDirectory(fs, "/work/teamB")).map(entry => Buffer.from(entry.name).toString()), numbered ? [] : ["report"]);
      assert.deepEqual((await readFuseDirectory(fs, "/work/dest")).map(entry => Buffer.from(entry.name).toString()).sort(), numbered ? ["report", "report.~1~"] : ["report"]);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/report")).toString(), numbered ? "beta" : "alpha");
      assert.equal(Buffer.from(await readFuseFile(fs, numbered ? "/work/dest/report.~1~" : "/work/teamB/report")).toString(), numbered ? "alpha" : "beta");
    });
  }
}

test("mv existing backup mode still rejects collisions when numbered backups exist", async () => {
  const fs = await fixture({ "teamA/report": "alpha", "teamB/report": "beta", "dest/report": "old", "dest/report.~1~": "older" });
  const result = await run("mv", ["--backup=existing", "teamA/report", "teamB/report", "dest"], { fs });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "mv: will not overwrite just-created 'dest/report' with 'teamB/report'\n");
  assert.deepEqual((await readFuseDirectory(fs, "/work/dest")).map(entry => Buffer.from(entry.name).toString()).sort(), ["report", "report.~1~", "report.~2~"]);
  for (const [path, contents] of [["dest/report", "alpha"], ["teamB/report", "beta"], ["dest/report.~1~", "older"], ["dest/report.~2~", "old"]]) {
    assert.equal(Buffer.from(await readFuseFile(fs, `/work/${path}`)).toString(), contents);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/work/teamA"), []);
});

test("mv allows replacing a just-moved empty directory", async () => {
  const fs = await fixture({ "teamB/report/file": "kept" });
  await mkdirFusePath(fs, "/work/teamA/report", { recursive: true });
  await mkdirFusePath(fs, "/work/dest");
  const result = await run("mv", ["teamA/report", "teamB/report", "dest"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/report/file")).toString(), "kept");
  for (const source of ["teamA/report", "teamB/report"]) await assert.rejects(statFusePath(fs, `/work/${source}`), { code: "ENOENT" });
});

test("mv does not reserve a destination after a failed source", async () => {
  const fs = await fixture({ "teamB/report": "kept" });
  await mkdirFusePath(fs, "/work/dest");
  const result = await run("mv", ["teamA/report", "teamB/report", "dest"], { fs });
  assert.equal(result.exitCode, 1);
  assert.doesNotMatch(result.stderr, /just-created/);
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/dest/report")).toString(), "kept");
  assert.deepEqual(await readFuseDirectory(fs, "/work/teamB"), []);
});
