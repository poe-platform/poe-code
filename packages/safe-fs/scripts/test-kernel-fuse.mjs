import { spawn, execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

if (process.platform !== "linux") throw new Error("Kernel FUSE conformance requires Linux");
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
await mkdir(resolve(root, "out"), { recursive: true });
const directory = await mkdtemp(resolve(root, "out/fuse-kernel-test-"));
let child, timer, failure;
const execute = promisify(execFile);
async function ownedNodes() {
  const nodes = [];
  const marker = "SAFE_FS_KERNEL_TEST_ROOT=" + directory;
  for (const pid of await readdir("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const environment = (await readFile("/proc/" + pid + "/environ", "utf8")).split("\0");
      const args = (await readFile("/proc/" + pid + "/cmdline", "utf8")).split("\0");
      if (environment.includes(marker) && args[0]?.endsWith("/node")) nodes.push(pid);
    } catch (error) { if (!["ENOENT", "ESRCH", "EACCES"].includes(error.code)) failure ??= error; }
  }
  return nodes;
}
let stopping;
function killTests() {
  return stopping ??= (async () => {
    const nodes = await ownedNodes();
    for (const pid of nodes) {
      try {
        for (const fd of await readdir("/proc/" + pid + "/fdinfo")) {
          const info = await readFile("/proc/" + pid + "/fdinfo/" + fd, "utf8");
          const connection = /^fuse_connection:\s*(\d+)$/m.exec(info)?.[1];
          if (!connection) continue;
          const path = "/sys/fs/fuse/connections/" + connection;
          if ((await stat(path)).uid !== process.getuid()) throw new Error("Foreign FUSE connection owner");
          await writeFile(path + "/abort", "1\n");
        }
      } catch (error) { if (!["ENOENT", "ESRCH"].includes(error.code)) failure ??= error; }
    }
    for (const pid of nodes) {
      try { process.kill(Number(pid), "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") failure ??= error; }
    }
    try { if (child?.pid) process.kill(-child.pid, "SIGKILL"); }
    catch (error) { if (error.code !== "ESRCH") failure ??= error; }
  })();
}
const interrupted = signal => { failure ??= new Error("Kernel FUSE test interrupted: " + signal); void killTests(); };
const signals = ["SIGTERM", "SIGHUP", "SIGINT"];
const listeners = signals.map(signal => [signal, () => interrupted(signal)]);
for (const [signal, listener] of listeners) process.on(signal, listener);
try {
  child = spawn(process.execPath, ["--expose-gc", "--import", "tsx", "--test",
    resolve(root, "packages/safe-fs/tests/integration/kernel-fuse-library.test.mjs"),
    resolve(root, "packages/safe-fs/tests/integration/kernel-fuse.test.ts")], {
    cwd: root, env: { ...process.env, SAFE_FS_KERNEL_TEST_ROOT: directory },
    detached: true, stdio: "inherit",
  });
  timer = setTimeout(() => { failure ??= new Error("Kernel FUSE tests exceeded 30 seconds"); killTests(); }, 30_000);
  const code = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", resolve); });
  if (code !== 0) failure ??= new Error("Kernel FUSE tests failed");
} catch (error) { failure ??= error; }
finally {
  clearTimeout(timer);
  await killTests();
  const decode = encoded => encoded.replace(/\\([0-7]{3})/g, (_, digits) => String.fromCharCode(Number.parseInt(digits, 8)));
  const mountPaths = async () => (await readFile("/proc/self/mounts", "utf8")).split("\n")
    .map(line => line.split(" ")[1]).filter(Boolean).map(decode)
    .filter(path => path.startsWith(directory + "/"));
  for (const mountpoint of await mountPaths()) {
    try { await execute("/usr/bin/fusermount3", ["-uz", "--", mountpoint], { timeout: 5000 }); }
    catch (error) { failure ??= error; }
  }
  if ((await mountPaths()).length === 0) {
    try { await rm(directory, { recursive: true }); } catch (error) { failure ??= error; }
  } else failure ??= new Error("Owned kernel mount remains after cleanup: " + directory);
  for (let attempt = 0; attempt < 100 && (await ownedNodes()).length; attempt++)
    await new Promise(resolve => setTimeout(resolve, 10));
  if ((await ownedNodes()).length) failure ??= new Error("Owned kernel processes remain after connection abort and kill");
  for (const [signal, listener] of listeners) process.off(signal, listener);
}
if (failure) throw failure;
