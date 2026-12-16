import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, readlinkFusePath, removeFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import type { LineEndingLimits } from "./internal.js";
import { createLineEndingExecutor } from "./command.js";

async function run(fs: FuseFileSystem, args: string[], limits: Partial<LineEndingLimits> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createLineEndingExecutor("dos2unix", { limits })({
    command: "dos2unix", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// dos2unix 7.5.x manual: -F converts the target, -R replaces the link,
// and -S (the default) preserves both. https://dos2unix.sourceforge.io/dos2unix/man1/dos2unix.htm
for (const flags of [[], ["-S"], ["--skip-symlink"], ["-F"], ["--follow-symlink"], ["-R"], ["--replace-symlink"], ["-F", "-S"], ["-R", "--skip-symlink"]]) {
  const option = flags.at(-1);
  const follow = option === "-F" || option === "--follow-symlink";
  const replace = option === "-R" || option === "--replace-symlink";
  test(`dos2unix ${flags.join(" ") || "default"} preserves the selected symlink policy`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", Buffer.from("a\r\n"));
    await symlinkFusePath(fs, "target", "/link");
    assert.deepEqual(await run(fs, [...flags, "link"]), {
      exitCode: 0, stdout: "", stderr: follow || replace
        ? "dos2unix: converting file link to Unix format...\n" : "dos2unix: Skipping symbolic link link.\n",
    });
    assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, replace ? "file" : "symlink");
    if (!replace) assert.equal(await readlinkFusePath(fs, "/link"), "target");
    assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), follow ? "a\n" : "a\r\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/link")).toString(), follow || replace ? "a\n" : "a\r\n");
  });
}

for (const option of ["-F", "-R", "-S"]) {
  test(`dos2unix ${option} applies to a new-file output symlink`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await writeFuseFile(fs, "/input", Buffer.from("a\r\n"));
    await writeFuseFile(fs, "/target", Buffer.from("original\r\n"));
    await symlinkFusePath(fs, "target", "/link");
    assert.deepEqual(await run(fs, [option, "-n", "input", "link"]), {
      exitCode: 0, stdout: "", stderr: option === "-S"
        ? "dos2unix: Skipping input, output file link is a symbolic link.\n"
        : "dos2unix: converting file input to file link in Unix format...\n",
    });
    assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), "a\r\n");
    assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), option === "-F" ? "a\n" : "original\r\n");
    assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, option === "-R" ? "file" : "symlink");
    assert.equal(Buffer.from(await readFuseFile(fs, "/link")).toString(), option === "-S" ? "original\r\n" : "a\n");
  });
}

for (const newFile of [false, true]) {
  test(`dos2unix converts through a symlinked parent: new-file=${newFile}`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await mkdirFusePath(fs, "/directory");
    await writeFuseFile(fs, "/directory/input", Buffer.from("a\r\n"));
    await symlinkFusePath(fs, "directory", "/alias");
    assert.deepEqual(await run(fs, ["-q", ...(newFile ? ["-n", "alias/input", "alias/output"] : ["alias/input"])]), {
      exitCode: 0, stdout: "", stderr: "",
    });
    assert.equal(await readlinkFusePath(fs, "/alias"), "directory");
    assert.equal(Buffer.from(await readFuseFile(fs, newFile ? "/directory/output" : "/directory/input")).toString(), "a\n");
    if (newFile) assert.equal(Buffer.from(await readFuseFile(fs, "/directory/input")).toString(), "a\r\n");
  });
}

for (const option of ["-F", "-R"]) {
  test(`dos2unix ${option} skips a dangling input symlink`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await symlinkFusePath(fs, "missing", "/link");
    assert.deepEqual(await run(fs, [option, "link"]), {
      exitCode: 0, stdout: "", stderr: "dos2unix: Skipping symbolic link link, target is not a regular file.\n",
    });
    assert.equal(await readlinkFusePath(fs, "/link"), "missing");
    await assert.rejects(readFuseFile(fs, "/missing"), { code: "ENOENT" });
  });
}

for (const parent of [false, true]) {
  test(`dos2unix refuses a retargeted ${parent ? "parent" : "file"} symlink before publication`, async context => {
    const memory = createMemoryFuseFileSystem();
    context.after(() => memory.destroy());
    await mkdirFusePath(memory, "/directory");
    await mkdirFusePath(memory, "/other");
    await writeFuseFile(memory, "/directory/input", Buffer.from("a\r\n"));
    await writeFuseFile(memory, "/other/input", Buffer.from("foreign\r\n"));
    await symlinkFusePath(memory, parent ? "directory" : "directory/input", "/link");
    let changed = false;
    const fs = { ...memory, async read(...args: Parameters<typeof memory.read>) {
      const bytes = await memory.read(...args);
      if (!changed) {
        changed = true;
        await removeFusePath(memory, "/link");
        await symlinkFusePath(memory, parent ? "other" : "other/input", "/link");
      }
      return bytes;
    } };
    const name = parent ? "link/input" : "link";
    assert.deepEqual(await run(fs, ["-F", name]), {
      exitCode: 2, stdout: "", stderr: `dos2unix: ${name}: Resource temporarily unavailable\ndos2unix: problems converting file ${name}\n`,
    });
    assert.equal(Buffer.from(await readFuseFile(memory, "/directory/input")).toString(), "a\r\n");
    assert.equal(Buffer.from(await readFuseFile(memory, "/other/input")).toString(), "foreign\r\n");
  });
}

for (const limits of [{ maxPathBytes: 32 }, { maxDepth: 1 }]) {
  test(`symlink expansion honors ${JSON.stringify(limits)}`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    const directory = "/" + "d".repeat(32);
    await mkdirFusePath(fs, directory);
    await writeFuseFile(fs, directory + "/input", Buffer.from("a\r\n"));
    await symlinkFusePath(fs, directory + "/input", "/link");
    assert.deepEqual(await run(fs, ["-F", "link"], limits), {
      exitCode: 2, stdout: "", stderr: "dos2unix: link: File name too long\ndos2unix: Skipping link, not a regular file.\n",
    });
    assert.equal(Buffer.from(await readFuseFile(fs, directory + "/input")).toString(), "a\r\n");
    assert.equal(await readlinkFusePath(fs, "/link"), directory + "/input");
  });
}

for (const option of ["-F", "-R"]) {
  test(`${option} leaves binary targets and links intact`, async context => {
    const fs = createMemoryFuseFileSystem();
    context.after(() => fs.destroy());
    await writeFuseFile(fs, "/target", Buffer.from("a\0\r\n"));
    await symlinkFusePath(fs, "target", "/link");
    assert.deepEqual(await run(fs, [option, "-q", "link"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(await readlinkFusePath(fs, "/link"), "target");
    assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), "a\0\r\n");
  });
}

test("stdout conversion follows the input link without publishing", async context => {
  const fs = createMemoryFuseFileSystem();
  context.after(() => fs.destroy());
  await writeFuseFile(fs, "/target", Buffer.from("a\r\n"));
  await symlinkFusePath(fs, "target", "/link");
  assert.deepEqual(await run(fs, ["-q", "-O", "link"]), { exitCode: 0, stdout: "a\n", stderr: "" });
  assert.equal(await readlinkFusePath(fs, "/link"), "target");
  assert.equal(Buffer.from(await readFuseFile(fs, "/target")).toString(), "a\r\n");
});
