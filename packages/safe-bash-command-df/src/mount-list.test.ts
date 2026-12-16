import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf, type DfMountEntry } from "./index.js";

const disk = { source: "/dev/disk", fstype: "vfs", target: "/", totalBytes: 1000, usedBytes: 200, totalInodes: 100 };
const bind = { ...disk, target: "/bind" };
const empty = { ...disk, source: "empty", target: "/empty", totalBytes: 0, usedBytes: 0 };
const pseudo = { ...disk, source: "pseudo", target: "/pseudo", pseudo: true };

// GNU coreutils 9.7 df.c: filter_mount_list prefers real device names and
// shorter mount targets; get_dev hides zero blocks unless -a or an operand.
// Sandbox filesystemId defaults to source; distinct IDs separate same-name mounts.
const cases: { name: string; mounts: readonly DfMountEntry[]; args?: string[]; expected: string[][] }[] = [
  { name: "duplicate source and empty capacity", mounts: [bind, empty, disk, pseudo], expected: [["/dev/disk", "1000", "200", "/"], ["total", "1000", "200", "-"]] },
  { name: "duplicate in reverse order", mounts: [disk, bind], expected: [["/dev/disk", "1000", "200", "/"], ["total", "1000", "200", "-"]] },
  { name: "all preserves duplicates and empty mounts", mounts: [disk, bind, empty, pseudo], args: ["--all"], expected: [["/dev/disk", "1000", "200", "/"], ["/dev/disk", "1000", "200", "/bind"], ["empty", "0", "0", "/empty"], ["pseudo", "1000", "200", "/pseudo"], ["total", "3000", "600", "-"]] },
  { name: "explicit operands preserve duplicate and empty mounts", mounts: [disk, bind, empty, pseudo], args: ["/bind", "/empty", "/pseudo"], expected: [["/dev/disk", "1000", "200", "/bind"], ["empty", "0", "0", "/empty"], ["pseudo", "1000", "200", "/pseudo"], ["total", "2000", "400", "-"]] },
  { name: "identity joins differently named bind sources", mounts: [{ ...bind, source: "/dev/alias", filesystemId: "disk" }, { ...disk, filesystemId: "disk" }], expected: [["/dev/disk", "1000", "200", "/"], ["total", "1000", "200", "-"]] },
  { name: "identity separates identical source names", mounts: [{ ...disk, filesystemId: "one" }, { ...bind, filesystemId: "two" }], expected: [["/dev/disk", "1000", "200", "/"], ["/dev/disk", "1000", "200", "/bind"], ["total", "2000", "400", "-"]] },
  { name: "real device name wins", mounts: [{ ...disk, source: "rootfs", filesystemId: "disk" }, { ...bind, filesystemId: "disk" }], expected: [["/dev/disk", "1000", "200", "/bind"], ["total", "1000", "200", "-"]] },
  { name: "type filters precede duplicate selection", mounts: [{ ...disk, fstype: "hidden" }, bind], args: ["-x", "hidden"], expected: [["/dev/disk", "1000", "200", "/bind"], ["total", "1000", "200", "-"]] },
  { name: "unknown capacity is not empty", mounts: [{ ...disk, totalBytes: null }], expected: [["/dev/disk", "-", "200", "/"], ["total", "0", "200", "-"]] },
  { name: "all mounts suppressed", mounts: [empty, pseudo], expected: [] },
];

for (const { name, mounts, args: extra = [], expected } of cases) {
  const args = ["-B1", "--output=source,size,used,target", "--total", ...extra];
  for (const mode of ["async", "sync"] as const) {
    test(`${mode} df mount listing: ${name}`, async () => {
      const before = structuredClone(mounts);
      const command = createDfCommand({ mounts, limits: { maxVisitedEntries: 1 } });
      let stdout = "", stderr = "";
      if (mode === "async") {
        const result = await command.execute({
          command: "df", args: createCommandArguments(args).args, cwd: "/", env: {},
          fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, expected.length ? 0 : 1);
        assert.equal(stderr, expected.length ? "" : "df: no file systems processed\n");
      } else {
        const output = evalSyncDf(args, "/", {}, () => { throw new Error("configured mounts must not inspect files"); }, command.execute);
        if (!expected.length) assert.equal(output, undefined);
        else assert.notEqual(output, undefined);
        stdout = output ?? "";
      }
      assert.deepEqual(stdout.trim().split("\n").slice(1).map(line => line.split(" ").filter(Boolean)), expected);
      assert.deepEqual(mounts, before);
    });
  }
}
