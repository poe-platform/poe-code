import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import process from "node:process";
import { release } from "node:os";
import { fileURLToPath } from "node:url";

const maxManifestBytes = 16384;
const maxBinaryBytes = 1048576;
let loading;

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function decimal(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 6
    && [...value].every(character => "0123456789".includes(character));
}

function libcVersion(value) {
  if (typeof value !== "string") return undefined;
  const parts = value.split(".");
  return parts.length === 2 && parts.every(decimal) ? parts.map(Number) : undefined;
}

function atLeast(version, minimum) {
  return version[0] > minimum[0] || version[0] === minimum[0] && version[1] >= minimum[1];
}

async function readAsset(filename, limit) {
  const handle = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let failed = false;
  let primary;
  let bytes;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw failure("EINVAL", "Native asset must be a regular file");
    if (!Number.isSafeInteger(stat.size) || stat.size <= 0) throw failure("EINVAL", "Invalid native asset size");
    if (stat.size > limit) throw failure("EFBIG", "Native asset exceeds its byte limit");
    bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const remaining = bytes.length - offset;
      const { bytesRead } = await handle.read(bytes, offset, remaining, offset);
      if (!Number.isSafeInteger(bytesRead) || bytesRead <= 0 || bytesRead > remaining) throw failure("EIO", "Incomplete native asset read");
      offset += bytesRead;
    }
    const { bytesRead } = await handle.read(Buffer.alloc(1), 0, 1, offset);
    if (bytesRead !== 0) throw failure("EIO", "Native asset changed while reading");
  } catch (error) {
    failed = true;
    primary = error;
  }
  try { await handle.close(); }
  catch (error) { if (!failed) throw error; }
  if (failed) throw primary;
  return bytes;
}

function validateManifest(value) {
  const invalid = () => { throw failure("EINVAL", "Invalid native seek manifest"); };
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || value.version !== 1 || value.napi !== 6 || value.maxBinaryBytes !== maxBinaryBytes
    || !Array.isArray(value.targets) || value.targets.length > 8) invalid();
  const selected = new Set();
  for (const target of value.targets) {
    if (target === null || typeof target !== "object" || Array.isArray(target)
      || !["linux", "darwin"].includes(target.platform) || !["x64", "arm64"].includes(target.arch)
      || !Number.isSafeInteger(target.size) || target.size <= 0 || target.size > maxBinaryBytes
      || typeof target.sha256 !== "string" || target.sha256.length !== 64
      || ![...target.sha256].every(character => "0123456789abcdef".includes(character))) invalid();
    if (target.platform === "darwin") {
      if (target.libc !== undefined || target.minimumLibc !== undefined || target.minimumOS !== "13.0") invalid();
    } else {
      if (!["glibc", "musl"].includes(target.libc) || target.minimumOS !== undefined) invalid();
      const minimum = libcVersion(target.minimumLibc);
      if (target.libc === "glibc" ? !minimum || !atLeast(minimum, [2, 31]) : target.minimumLibc !== undefined) invalid();
    }
    const key = `${target.platform}-${target.arch}${target.libc === undefined ? "" : "-" + target.libc}`;
    if (selected.has(key)) invalid();
    selected.add(key);
  }
  return value;
}

async function load() {
  const platform = process.platform;
  const arch = process.arch;
  const napi = process.versions.napi;
  if (!["linux", "darwin"].includes(platform) || !["x64", "arm64"].includes(arch) || !decimal(napi) || Number(napi) < 6) {
    throw failure("ENOTSUP", "Native seek is unavailable for this runtime");
  }
  let libc;
  let version;
  if (platform === "darwin") {
    const kernel = release().split(".");
    if (kernel.length !== 3 || !kernel.every(decimal) || Number(kernel[0]) < 22)
      throw failure("ENOTSUP", "Native filesystem requires macOS 13 or newer");
  } else {
    const report = process.report;
    const getReport = report?.getReport;
    if (typeof getReport !== "function") throw failure("ENOTSUP", "Native seek requires a known libc runtime");
    const runtime = Reflect.apply(getReport, report, []);
    const reported = runtime?.header?.glibcVersionRuntime;
    const interpreter = `/lib/ld-musl-${arch === "x64" ? "x86_64" : "aarch64"}.so.1`;
    const musl = Array.isArray(runtime?.sharedObjects) && runtime.sharedObjects.includes(interpreter);
    if (reported !== undefined) {
      version = libcVersion(reported);
      if (musl || !version || !atLeast(version, [2, 31]))
        throw failure("ENOTSUP", "Native seek requires glibc 2.31 or newer");
      libc = "glibc";
    } else if (musl) libc = "musl";
    else throw failure("ENOTSUP", "Native seek requires a known libc runtime");
  }
  const manifestPath = fileURLToPath(new URL("manifest.json", import.meta.url));
  const manifest = validateManifest(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readAsset(manifestPath, maxManifestBytes))));
  const target = manifest.targets.find(candidate => candidate.platform === platform && candidate.arch === arch && candidate.libc === libc);
  if (!target || libc === "glibc" && !atLeast(version, libcVersion(target.minimumLibc))) throw failure("ENOTSUP", "Native seek has no compatible asset");
  const filename = fileURLToPath(new URL(`${target.platform}-${target.arch}${target.libc === undefined ? "" : "-" + target.libc}.node`, import.meta.url));
  const bytes = await readAsset(filename, maxBinaryBytes);
  if (bytes.length !== target.size || createHash("sha256").update(bytes).digest("hex") !== target.sha256) {
    throw failure("EIO", "Native seek asset integrity check failed");
  }
  const require = createRequire(import.meta.url);
  const binding = require(filename);
  if (binding === null || typeof binding !== "object" || typeof binding.seekEnd !== "function") {
    throw failure("EIO", "Invalid native seek binding");
  }
  for (const [name, operation] of Object.entries(binding)) {
    if (!name.startsWith("real") && name !== "seekEnd") continue;
    binding[name] = (...args) => {
      let complete;
      const promise = new Promise((resolve, reject) => {
        complete = (error, result) => error === null ? resolve(result) : reject(error);
      });
      // Admission remains outside the executor: invalid arguments still throw
      // synchronously, while native completion resolves/rejects the Promise.
      operation.call(binding, ...args, complete);
      return promise;
    };
  }
  return binding;
}

export function loadBinding() {
  loading ??= Promise.resolve().then(load);
  return loading;
}

import { readFileSync, realpathSync } from "node:fs";
import { Socket } from "node:net";
import { execFileSync } from "node:child_process";
export const kernelMountOwnerEntry = import.meta.url;
const decode = value => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
const mountRecords = () => readFileSync("/proc/self/mountinfo", "utf8").split("\n").map(line => {
  const fields = line.split(" "), separator = fields.indexOf("-");
  return { id: fields[0], path: decode(fields[4] ?? ""), type: fields[separator + 1], source: decode(fields[separator + 2] ?? "") };
});
export async function unmountOwnedKernelMount(nonce, mountId) {
  const matches = mountRecords().filter(mount => mount.type === "fuse" && mount.source === "safe-fs-" + nonce);
  if (!matches.length) return;
  if (matches.length !== 1 || mountId !== undefined && matches[0].id !== mountId)
    throw Object.assign(new Error("FUSE mount identity changed"), { code: "EIO" });
  const target = matches[0];
  // O_PATH pins the current root without requesting metadata from a dead daemon.
  // Its mount ID confirms that this is the topmost mount at the current path.
  const held = await open(target.path, 0x200000 | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const fd = held.fd;
  try {
    const top = /^mnt_id:\s+(\d+)$/m.exec(readFileSync("/proc/self/fdinfo/" + fd, "utf8"))?.[1];
    if (top !== target.id) throw Object.assign(new Error("Owned FUSE mount is hidden by another mount"), { code: "EBUSY" });
    // Same-user namespace changes between this check and pathname unmount remain
    // a race; the ordinary mount is not a namespace sandbox.
    execFileSync("/usr/bin/fusermount3", ["-uz", "--", target.path], { stdio: ["ignore", "ignore", "pipe"], timeout: 5000 });
    if (mountRecords().some(mount => mount.id === target.id))
      throw Object.assign(new Error("Owned FUSE mount remains after unmount"), { code: "EBUSY" });
  } finally { await held.close(); }
}

async function runKernelMountOwner(binding, requested, nonce) {
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, () => {});
  let descriptor, mountId, socket;
  const cleanup = async () => {
    if (descriptor !== undefined) { binding.closeDescriptor(descriptor); descriptor = undefined; }
    await unmountOwnedKernelMount(nonce, mountId);
  };
  try {
    const mountpoint = realpathSync(requested);
    descriptor = binding.mountDescriptor(Buffer.from(mountpoint), Buffer.from(nonce));
    const mounted = mountRecords().filter(mount => mount.type === "fuse" && mount.source === "safe-fs-" + nonce);
    if (mounted.length !== 1) throw new Error("Cannot identify created FUSE mount");
    mountId = mounted[0].id;
    binding.sendDescriptor(3, descriptor);
    binding.closeDescriptor(descriptor); descriptor = undefined;
    socket = new Socket({ fd: 3, readable: true, writable: true });
    let done = false;
    const finish = async () => {
      if (done) return;
      done = true;
      try { await cleanup(); process.exitCode = 0; }
      catch (error) { console.error(error); process.exitCode = 1; }
      socket.destroy();
      if (process.connected) process.disconnect();
    };
    socket.on("end", finish).on("error", finish);
    socket.resume();
    process.send({ ready: true, mountId });
  } catch (error) {
    if (process.connected) process.send({ error: { code: error.code ?? "EIO", message: error.message } });
    try { await cleanup(); } catch (failure) { console.error(failure); }
    if (socket) socket.destroy(); else binding.closeDescriptor(3);
    if (process.connected) process.disconnect();
    process.exitCode = 1;
  }
}

if (import.meta.url?.startsWith("file:") && process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--safe-fs-mount-owner") {
  void (async () => {
    await runKernelMountOwner(await loadBinding(), ...process.argv.slice(3));
  })();
}
