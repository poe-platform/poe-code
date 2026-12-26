import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import test from "node:test";
import { runNativeOracle } from "./native-oracle.mjs";

async function fixture(t) {
  const root = await mkdtemp(join(process.cwd(), ".native-oracle-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "fixture");
  const canary = join(root, "canary");
  await mkdir(cwd);
  await writeFile(canary, "untouched");
  return { cwd, canary };
}

test("native oracle requires explicit review before starting any program", async t => {
  const { cwd, canary } = await fixture(t);
  for (const script of [`printf changed > '${canary}'`, `rm -f '${canary}'`]) {
    await assert.rejects(runNativeOracle("/bin/bash", ["-c", script], { cwd }), /review/i);
  }
  assert.equal(await readFile(canary, "utf8"), "untouched");
});

test("native oracle returns bytes, exit status and fixture effects", async t => {
  const { cwd } = await fixture(t);
  await writeFile(join(cwd, "input"), "original");
  const result = await runNativeOracle("/bin/bash", ["-c", "cat; printf '\\377' >&2; cp input output; exit 7"], {
    reviewed: true, cwd, input: Buffer.from([0, 255, 10]),
  });
  assert.equal(result.status, 7);
  assert.deepEqual(result.stdout, Buffer.from([0, 255, 10]));
  assert.deepEqual(result.stderr, Buffer.from([255]));
  assert.equal(await readFile(join(cwd, "output"), "utf8"), "original");
});

for (const route of ["absolute", "traversal", "symlink", "subprocess"]) {
  test(`native oracle cannot overwrite a host canary through ${route}`, async t => {
    const { cwd, canary } = await fixture(t);
    await symlink(canary, join(cwd, "escape"));
    const target = route === "traversal" ? `../../../../${canary.slice(1)}` : route === "symlink" ? "escape" : canary;
    const write = `printf changed > '${target}'`;
    const script = route === "subprocess" ? `/bin/bash -c ${JSON.stringify(write)}` : write;
    const result = await runNativeOracle("/bin/bash", ["-c", `mkdir -p '${dirname(canary)}'; ${script}; cat '${canary}'`], { cwd, reviewed: true });
    assert.equal(result.status, 0, result.stderr.toString());
    assert.equal(result.stdout.toString(), "changed");
    assert.equal(await readFile(canary, "utf8"), "untouched");
  });
}

test("sandbox hides host environment, sockets, devices and writable system files", async t => {
  const { cwd, canary } = await fixture(t);
  process.env.NATIVE_ORACLE_HOST_SECRET = "must-not-be-inherited";
  t.after(() => { delete process.env.NATIVE_ORACLE_HOST_SECRET; });
  const result = await runNativeOracle("/bin/bash", ["-c", `
    test -z "\${NATIVE_ORACLE_HOST_SECRET-}" &&
    test ! -e '${canary}' && test ! -e /run && test ! -e /sys &&
    test ! -e /dev/tty && test ! -e /etc/passwd &&
    grep -q '^CapEff:[[:space:]]*0000000000000000' /proc/self/status &&
    ! unshare -Ur true && ! touch /usr/bin/native-oracle-write-probe
  `], { cwd, reviewed: true });
  assert.equal(result.status, 0, result.stderr.toString());
});

test("timeout kills descendants, including children in another session", async t => {
  const { cwd, canary } = await fixture(t);
  await writeFile(join(cwd, "input"), "original");
  async function descendants(pid) {
    let children;
    try { children = (await readFile(`/proc/${pid}/task/${pid}/children`, "utf8")).trim().split(/\s+/).filter(Boolean); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
    return [...children, ...(await Promise.all(children.map(descendants))).flat()];
  }
  const running = runNativeOracle("/bin/bash", ["-c", `
    printf changed >input
    setsid /bin/bash -c 'sleep 1; printf changed > "${canary}"' &
    wait
  `], { cwd, reviewed: true, timeout: 500 });
  const rejected = assert.rejects(running, /deadline/);
  await new Promise(resolve => setTimeout(resolve, 100));
  const pids = await descendants(process.pid);
  assert.ok(pids.length >= 4, "observe the live sandbox and its descendants before cancellation");
  await rejected;
  await new Promise(resolve => setTimeout(resolve, 1200));
  assert.equal(await readFile(canary, "utf8"), "untouched");
  assert.equal(await readFile(join(cwd, "input"), "utf8"), "original");
  for (const pid of pids) {
    try { assert.match(await readFile(`/proc/${pid}/stat`, "utf8"), /^\d+ \(.+\) [ZX] /, `sandbox descendant ${pid} is still running`); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
});

test("output and file growth are bounded for sandbox children", async t => {
  const { cwd } = await fixture(t);
  await assert.rejects(runNativeOracle("/bin/bash", ["-c", "yes"], { cwd, reviewed: true }), /output|limit/i);
  const growth = await runNativeOracle("python3", ["-c", "open('large', 'wb').truncate(17 * 1024 * 1024)"], { cwd, reviewed: true });
  assert.notEqual(growth.status, 0);
  assert.match(growth.stderr.toString(), /File too large/);
  assert.equal((await stat(join(cwd, "large"))).size, 0);
  const result = await runNativeOracle("/bin/bash", ["-c", "ulimit -f; ulimit -v; ulimit -u; ulimit -t; ulimit -c"], { reviewed: true });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.doesNotMatch(result.stdout.toString(), /unlimited/);
});

test("sandbox network namespace cannot connect to a host listener", async t => {
  const server = createServer(socket => socket.end("host capability"));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const result = await runNativeOracle("python3", ["-c", `
import socket
try:
    socket.create_connection(('127.0.0.1', ${server.address().port}), timeout=1)
except OSError:
    print('isolated')
else:
    raise RuntimeError('reached host listener')
`], { reviewed: true });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), "isolated\n");
});

test("fixture round trips preserve links and never restore files through a host symlink", async t => {
  const { cwd, canary } = await fixture(t);
  await symlink(canary, join(cwd, "escape"));
  const result = await runNativeOracle("/bin/bash", ["-c", "rm escape; mkdir escape; printf local >escape/file; ln escape/file hard; ln -s escape/file soft"], { cwd, reviewed: true });
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(await readFile(canary, "utf8"), "untouched");
  assert.equal((await stat(join(cwd, "escape/file"))).ino, (await stat(join(cwd, "hard"))).ino);
  const next = await runNativeOracle("/bin/bash", ["-c", "printf updated >hard; cat soft"], { cwd, reviewed: true });
  assert.equal(next.stdout.toString(), "updated");
  assert.equal(await readFile(join(cwd, "escape/file"), "utf8"), "updated");
});

test("fixture sockets are rejected without exposing them to a native process", async t => {
  const { cwd } = await fixture(t);
  const server = createServer();
  await new Promise(resolve => server.listen(join(cwd, "socket"), resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await assert.rejects(runNativeOracle("/bin/true", [], { cwd, reviewed: true }), /sockets/);
});

test("unavailable isolation never falls back to executing the probe", async t => {
  const { cwd, canary } = await fixture(t);
  const saved = process.env.PATH;
  process.env.PATH = cwd;
  try {
    await assert.rejects(runNativeOracle("/bin/bash", ["-c", `printf changed > '${canary}'`], { reviewed: true }), { code: "ENOENT" });
    assert.equal(await readFile(canary, "utf8"), "untouched");
    assert.deepEqual(await readdir(cwd), []);
  } finally { process.env.PATH = saved; }
});

test("read-only native comparisons can share a fixture directory", async t => {
  const { cwd } = await fixture(t);
  await writeFile(join(cwd, "input"), "shared");
  const results = await Promise.all(Array.from({ length: 4 }, () => runNativeOracle("cat", ["input"], { cwd, reviewed: true })));
  for (const result of results) assert.equal(result.stdout.toString(), "shared");
});
