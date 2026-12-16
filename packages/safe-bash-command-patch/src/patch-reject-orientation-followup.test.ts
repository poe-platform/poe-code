import { readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { contents, replacement, run, type Files } from "./helpers.test.js";

const formats = {
  unified: {
    deletion: "--- a\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n",
    creation: "--- /dev/null\n+++ a\n@@ -0,0 +1 @@\n+old\n",
  },
  context: {
    deletion: "*** a\n--- /dev/null\n***************\n*** 1 ****\n- old\n--- 0 ----\n",
    creation: "*** /dev/null\n--- a\n***************\n*** 0 ****\n--- 1 ----\n+ old\n",
  },
} as const;
const profiles = [
  { name: "default", args: [] },
  { name: "batch", args: ["--batch"] },
  { name: "force", args: ["-f"] },
  { name: "reverse", args: ["-R"] },
  { name: "reverse force", args: ["-R", "-f"] },
  { name: "force before batch", args: ["-f", "--batch"] },
] as const;
const second = replacement.replace("--- target", "--- a").replace("+++ target", "+++ unused-long-name");
const reverseSecond = "--- unused-long-name\n+++ a\n@@ -1 +1 @@\n-new\n+old\n";

async function namespace(fs: FuseFileSystem) {
  const files: Record<string, string> = {};
  const directories: string[] = [];
  const visit = async (relative: string): Promise<void> => {
    for (const entry of await readFuseDirectory(fs, `/work/${relative}`)) {
      const name = new TextDecoder().decode(entry.name);
      const path = relative ? `${relative}/${name}` : name;
      if (entry.type === "directory") { directories.push(path); await visit(path); }
      else {
        assert.equal(entry.type, "file", `unexpected namespace entry ${path}`);
        files[path] = await contents(fs, path);
      }
    }
  };
  assert.equal((await statFusePath(fs, "/work", { followFinal: false })).type, "directory");
  await visit("");
  return { files, directories: directories.sort(), rootExists: true };
}

interface Fixture {
  readonly format?: keyof typeof formats;
  readonly creation?: boolean;
  readonly args: readonly string[];
  readonly sequential?: boolean;
  readonly existingAuxiliaries?: boolean;
}

async function check(fixture: Fixture) {
  const format = formats[fixture.format ?? "unified"];
  const creation = fixture.creation ?? false;
  const reverse = fixture.args.includes("-R");
  const force = fixture.args.includes("-f");
  const dryRun = fixture.args.includes("--dry-run");
  const skipped = !force && !fixture.args.includes("--batch");
  const declaredCreation = creation !== reverse;
  const deletion = force || skipped ? !declaredCreation : declaredCreation;
  const rejectOption = fixture.args.indexOf("-r");
  const rejectName = rejectOption < 0 ? "a.rej" : fixture.args[rejectOption + 1]!;
  const saveReject = !dryRun && rejectName !== "-";
  const files: Files = {
    a: "wrong\n", "unused-long-name": "old\n", "sentinels/untouched": "boundary bytes\n",
    ...(fixture.existingAuxiliaries ? { "a.orig": "stale backup\n", "a.rej": "stale rejects\n" } : {}),
  };
  const input = format[creation ? "creation" : "deletion"] + (fixture.sequential ? second : "");
  const args = ["-p0", ...fixture.args];
  const actual = await run("patch", args, { files, input });
  const final = { ...files };
  if (!dryRun && (!skipped || fixture.sequential) && !args.includes("--no-backup-if-mismatch")) final["a.orig"] = "wrong\n";
  if (saveReject) final[rejectName] = format[deletion ? "deletion" : "creation"]
    + (fixture.sequential ? reverse ? reverseSecond : second : "");
  assert.equal(actual.exitCode, 1, actual.stderr);
  assert.deepEqual(await namespace(actual.fs), {
    files: final, directories: ["sentinels"], rootExists: true,
  }, "complete namespace, including original target, backup, rejects, unused candidate and sentinel");
  assert.equal(actual.stderr, "");
  const heading = `${dryRun ? "checking" : "patching"} file a\n`;
  const failure = "Hunk #1 FAILED at 1.\n";
  const summary = `1 out of 1 hunk FAILED${saveReject ? ` -- saving rejects to file ${rejectName}` : ""}\n`;
  const retained = deletion ? "Not deleting file a as content differs from patch\n" : "";
  const tail = fixture.sequential ? heading + failure + summary : "";
  if (skipped) {
    assert.equal(actual.stdout, heading + "Reversed (or previously applied) patch detected!  Skipping patch.\n"
      + `1 out of 1 hunk ignored${saveReject ? ` -- saving rejects to file ${rejectName}` : ""}\n` + tail);
    return;
  }
  const virtualReversal = force ? "" : "Reversed (or previously applied) patch detected!  Assuming -R.\n";
  assert.equal(actual.stdout, heading + virtualReversal + failure + summary + retained + tail);
}

for (const format of ["unified", "context"] as const) for (const creation of [false, true]) {
  for (const profile of profiles) test(`reject orientation ${format} ${creation ? "creation" : "deletion"}: ${profile.name}`, async () => {
    await check({ format, creation, args: profile.args });
  });
}

for (const profile of profiles) test(`failed deletion retains candidate and appends exact rejects: ${profile.name}`, async () => {
  await check({ args: profile.args, sequential: true });
});

for (const creation of [false, true]) for (const args of [
  ["--no-backup-if-mismatch"], ["-r", "chosen.rej"], ["-r", "-"], ["--dry-run"],
] as const) test(`reject orientation actual-write-only auxiliaries, reverse=${creation}: ${args.join(" ")}`, async () => {
  await check({ creation, args: [...(creation ? ["-R"] : []), ...args], sequential: true, existingAuxiliaries: true });
});

for (const args of [[], ["-R"], ["-f"], ["-R", "-f"], ["--dry-run"]]) {
  test(`reject orientation atomic conflicts leave the full namespace unchanged: ${args.join(" ")}`, async () => {
    const files = { a: "wrong\n", "a.orig": "prior backup\n", "a.rej": "prior rejects\n", "sentinel": "untouched\n" };
    const actual = await run("patch", ["--atomic", "--batch", "-p0", ...args], { files, input: formats.unified.deletion });
    assert.equal(actual.exitCode, 1);
    assert.equal(actual.stdout, "");
    assert.match(actual.stderr, /hunk 1 does not match a/u);
    assert.deepEqual(await namespace(actual.fs), { files, directories: [], rootExists: true });
  });
}
