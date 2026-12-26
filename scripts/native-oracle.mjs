import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmod, link, lstat, mkdir, readFile, readdir, readlink, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const maxBytes = 16 * 1024 * 1024;
const maxEntries = 4096;

// Only fixture data crosses the boundary. Never bind a caller's directory: even
// a read-only bind can expose host Unix sockets and credential files via links.
async function snapshot(root) {
  const entries = [];
  const inodes = new Map();
  let bytes = 0;
  async function visit(relative) {
    for (const name of (await readdir(join(root, relative))).sort()) {
      const path = relative ? `${relative}/${name}` : name;
      const host = join(root, path);
      const stat = await lstat(host);
      const entry = { path, mode: stat.mode & 0o777, atime: stat.atimeMs / 1000, mtime: stat.mtimeMs / 1000 };
      assert.ok(entries.length < maxEntries, "Native oracle fixture entry limit exceeded");
      entries.push(entry);
      if (stat.isSymbolicLink()) Object.assign(entry, { type: "symlink", target: await readlink(host) });
      else if (stat.isDirectory()) {
        Object.assign(entry, { type: "directory" });
        await visit(path);
      } else {
        assert.ok(stat.isFile(), "Native oracle fixtures cannot contain sockets, devices or FIFOs");
        const identity = `${stat.dev}:${stat.ino}`;
        if (inodes.has(identity)) Object.assign(entry, { type: "hardlink", target: inodes.get(identity) });
        else {
          assert.ok(stat.size <= maxBytes - bytes, "Native oracle fixture byte limit exceeded");
          const data = await readFile(host);
          bytes += data.length;
          assert.ok(bytes <= maxBytes, "Native oracle fixture byte limit exceeded");
          Object.assign(entry, { type: "file", data: data.toString("base64") });
          inodes.set(identity, path);
        }
      }
    }
  }
  await visit("");
  return entries;
}

// Validate the complete result before touching the host. Rebuild directories
// and regular files first, links last; never write through an oracle's symlink.
async function restore(root, entries) {
  assert.ok(Array.isArray(entries) && entries.length <= maxEntries, "Invalid oracle snapshot");
  const paths = new Map();
  let bytes = 0;
  for (const entry of entries) {
    assert.ok(typeof entry.path === "string" && entry.path.length > 0 && !entry.path.includes("\0") &&
      entry.path.split("/").every(part => part && part !== "." && part !== ".."), "Invalid oracle snapshot path");
    assert.ok(!paths.has(entry.path), "Duplicate oracle snapshot path");
    assert.ok(["directory", "file", "symlink", "hardlink"].includes(entry.type), "Invalid oracle snapshot type");
    assert.ok(Number.isInteger(entry.mode) && entry.mode >= 0 && entry.mode <= 0o777, "Invalid oracle mode");
    assert.ok(Number.isFinite(entry.atime) && Number.isFinite(entry.mtime), "Invalid oracle timestamps");
    if (entry.type === "file") {
      assert.equal(typeof entry.data, "string");
      bytes += Buffer.byteLength(entry.data, "base64");
      assert.ok(bytes <= maxBytes, "Native oracle snapshot byte limit exceeded");
    }
    if (entry.type.endsWith("link")) assert.ok(typeof entry.target === "string" && !entry.target.includes("\0"), "Invalid oracle link");
    paths.set(entry.path, entry);
  }
  for (const entry of entries) {
    const parts = entry.path.split("/");
    while (parts.length > 1) {
      parts.pop();
      assert.equal(paths.get(parts.join("/"))?.type, "directory", "Oracle snapshot has a non-directory ancestor");
    }
    if (entry.type === "hardlink") assert.equal(paths.get(entry.target)?.type, "file", "Invalid oracle hardlink target");
  }
  for (const name of await readdir(root)) await rm(join(root, name), { recursive: true, force: true });
  for (const entry of entries.filter(e => e.type === "directory").sort((a, b) => a.path.split("/").length - b.path.split("/").length)) {
    await mkdir(join(root, entry.path), { mode: 0o700 });
  }
  for (const entry of entries.filter(e => e.type === "file")) await writeFile(join(root, entry.path), Buffer.from(entry.data, "base64"), { flag: "wx", mode: 0o600 });
  for (const entry of entries.filter(e => e.type.endsWith("link"))) {
    if (entry.type === "symlink") await symlink(entry.target, join(root, entry.path));
    else await link(join(root, entry.target), join(root, entry.path));
  }
  for (const entry of [...entries].reverse()) {
    if (entry.type !== "symlink") {
      await chmod(join(root, entry.path), entry.mode);
      await utimes(join(root, entry.path), entry.atime, entry.mtime);
    }
  }
}

/**
 * Run a reviewed native reference in a disposable Linux namespace. `cwd` must
 * be a private test fixture directory, whose contents are replaced on success.
 * Unreviewed probes and unavailable isolation are errors, never host fallbacks.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {{reviewed?: boolean, cwd?: string, input?: string | Uint8Array, timeout?: number}} options
 * @returns {Promise<{status: number, stdout: Buffer, stderr: Buffer}>}
 */
export async function runNativeOracle(command, args, options = {}) {
  assert.equal(options.reviewed, true, "Native oracle probes require explicit review");
  assert.equal(process.platform, "linux", "Native oracle isolation requires Linux and Bubblewrap");
  const timeout = options.timeout ?? 5000;
  assert.ok(Number.isInteger(timeout) && timeout > 0 && timeout <= 5000, "Invalid oracle deadline");
  const cwd = options.cwd === undefined ? undefined : await realpath(options.cwd);
  assert.ok(cwd === undefined || cwd !== "/" && cwd !== resolve("."), "Oracle cwd must be a private fixture directory");
  const entries = cwd ? await snapshot(cwd) : [];
  const request = JSON.stringify({ command, args, input: Buffer.from(options.input ?? "").toString("base64"), entries });
  assert.ok(Buffer.byteLength(request) <= maxBytes * 2, "Native oracle input limit exceeded");
  const runner = fileURLToPath(new URL("./native-oracle.py", import.meta.url));
  const argv = [
    "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--size", String(64 * 1024 * 1024), "--tmpfs", "/",
    "--ro-bind", "/usr/bin", "/usr/bin", "--ro-bind", "/usr/lib", "/usr/lib",
    "--ro-bind", "/usr/share", "/usr/share", "--symlink", "usr/bin", "/bin",
    "--ro-bind", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64",
    "--ro-bind", runner, "/runner.py", "--proc", "/proc", "--remount-ro", "/proc",
    "--dir", "/dev", "--ro-bind", "/dev/null", "/dev/null", "--symlink", "/proc/self/fd", "/dev/fd",
    "--dir", "/workspace", "--dir", "/tmp", "--chdir", "/workspace", "--clearenv",
    "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "HOME", "/workspace",
    "--setenv", "TMPDIR", "/tmp", "--setenv", "LC_ALL", "C", "--setenv", "TZ", "UTC",
    "--", "/usr/bin/python3", "-I", "/runner.py",
  ];
  const result = await new Promise((resolveResult, reject) => {
    const child = spawn("bwrap", argv, { detached: true, env: { PATH: process.env.PATH }, stdio: ["pipe", "pipe", "pipe"] });
    const stdout = [], stderr = [];
    let size = 0, failure;
    const kill = () => {
      if (child.pid) {
        try { process.kill(-child.pid, "SIGKILL"); }
        catch (error) { if (error.code !== "ESRCH") failure ??= error; }
      }
    };
    const stop = error => { failure ??= error; kill(); };
    const timer = setTimeout(() => stop(new Error("Native oracle exceeded its hard deadline")), timeout);
    const collect = chunks => chunk => {
      size += chunk.length;
      if (size > maxBytes * 2) stop(new Error("Native oracle output limit exceeded"));
      else chunks.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.stdin.on("error", error => { if (error.code !== "EPIPE") stop(error); });
    child.on("error", stop);
    child.once("close", code => {
      clearTimeout(timer);
      kill();
      if (failure) reject(failure);
      else if (code !== 0) reject(new Error(`Native oracle sandbox failed: ${Buffer.concat(stderr)}`));
      else {
        try { resolveResult(JSON.parse(Buffer.concat(stdout).toString())); }
        catch (error) { reject(error); }
      }
    });
    child.stdin.end(request);
  });
  assert.ok(Number.isInteger(result.status) && result.status >= 0 && result.status <= 255, "Oracle terminated without an exit status");
  // Read-only comparisons can run concurrently against one fixture directory.
  // Access-time changes alone do not require rebuilding the host fixture.
  const effects = values => values.map(entry => ({ ...entry, atime: 0 }));
  if (cwd && !isDeepStrictEqual(effects(entries), effects(result.entries))) await restore(cwd, result.entries);
  return { status: result.status, stdout: Buffer.from(result.stdout, "base64"), stderr: Buffer.from(result.stderr, "base64") };
}
