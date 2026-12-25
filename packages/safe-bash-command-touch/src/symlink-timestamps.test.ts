import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createTouchCommand } from "./index.js";

// GNU touch's documented -h contract: affect each symbolic link instead of
// its referent, including dangling links; -a and -m select the timestamps.
for (const { flags, target, access, modify, follow } of [
 { flags: ["-h"], target: "target", access: true, modify: true, follow: false },
 { flags: ["--no-dereference"], target: "missing", access: true, modify: true, follow: false },
 { flags: ["-h", "-a"], target: "target", access: true, modify: false, follow: false },
 { flags: ["-h", "-m"], target: "target", access: false, modify: true, follow: false },
 { flags: [], target: "target", access: true, modify: true, follow: true },
]) test(`touch ${flags.join(" ")} timestamps ${follow ? "the referent" : "the link"} (${target})`, async () => {
 const fs = createMemoryFuseFileSystem();
 try {
  const contents = new TextEncoder().encode("preserved");
  await writeFuseFile(fs, "/target", contents);
  await writeFuseFile(fs, "/ordinary", contents);
  const link = await fs.symlink!(fs.root, new TextEncoder().encode("link"), new TextEncoder().encode(target));
  await fs.setattr!(link.ino, { atimeNs: 111n, mtimeNs: 222n });
  await fs.forget(link.ino, 1);
  const beforeTarget = await statFusePath(fs, "/target");
  const values = createCommandArguments([...flags, "-d", "2020-01-02 03:04:05.125", "/link", "/ordinary"]);
  let stdout = "", stderr = "";
  const result = await createTouchCommand().execute({
   command: "touch", args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC" }, fs,
   stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
  const expected = 1577934245125000000n;
  const afterLink = await statFusePath(fs, "/link", { followFinal: false });
  const afterTarget = await statFusePath(fs, "/target");
  assert.equal(afterLink.type, "symlink");
  assert.equal(afterLink.atimeNs, !follow && access ? expected : 111n);
  assert.equal(afterLink.mtimeNs, !follow && modify ? expected : 222n);
  assert.equal(afterTarget.atimeNs, follow ? expected : beforeTarget.atimeNs);
  assert.equal(afterTarget.mtimeNs, follow ? expected : beforeTarget.mtimeNs);
  const ordinary = await statFusePath(fs, "/ordinary");
  if (access) assert.equal(ordinary.atimeNs, expected);
  if (modify) assert.equal(ordinary.mtimeNs, expected);
  if (target === "missing") await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(fs, "/target"), contents);
 } finally { await fs.destroy(); }
});

test("touch -h reports a backend rejection and still timestamps the next operand", async () => {
 const fs = createMemoryFuseFileSystem();
 try {
  await writeFuseFile(fs, "/ordinary", new TextEncoder().encode("preserved"));
  const link = await fs.symlink!(fs.root, new TextEncoder().encode("link"), new TextEncoder().encode("missing"));
  await fs.setattr!(link.ino, { atimeNs: 111n, mtimeNs: 222n });
  const setattr = fs.setattr!.bind(fs);
  fs.setattr = async (ino, ...args) => {
   if (await fs.sameInode!(ino, link.ino)) throw new FsError("ENOTSUP", { syscall: "setattr", message: "backend rejects symlink timestamps" });
   return setattr(ino, ...args);
  };
  const values = createCommandArguments(["-h", "-d", "2020-01-02 03:04:05.125", "/link", "/ordinary"]);
  let stdout = "", stderr = "";
  const result = await createTouchCommand().execute({
   command: "touch", args: values.args, argumentValues: values, cwd: "/", env: { TZ: "UTC" }, fs,
   stdin: toByteSource(""), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.equal(stdout, "");
  assert.ok(stderr.includes("backend rejects symlink timestamps"), stderr);
  const afterLink = await statFusePath(fs, "/link", { followFinal: false });
  assert.equal(afterLink.atimeNs, 111n);
  assert.equal(afterLink.mtimeNs, 222n);
  const ordinary = await statFusePath(fs, "/ordinary");
  assert.equal(ordinary.atimeNs, 1577934245125000000n);
  assert.equal(ordinary.mtimeNs, 1577934245125000000n);
  await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
  await fs.forget(link.ino, 1);
 } finally { await fs.destroy(); }
});
