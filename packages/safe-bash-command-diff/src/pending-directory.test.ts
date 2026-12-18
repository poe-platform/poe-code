import assert from "node:assert/strict";
import test from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { toByteSource } from "safe-bash-contracts";
import { createDiffCommand } from "./index.js";
import { filesystem, run } from "./helpers.test-support.js";

for (const [width, outcome] of [[8, "success"], [32, "success"], [32, "write"], [32, "cancel"], [32, "denied"]] as const) test(`pending directory pairs stay bounded at width ${width}: ${outcome}`, async t => {
  const suffix = Array.from({ length: 3 }, () => "d".repeat(200)).join("/");
  const left = `left/${suffix}`, right = `right/${suffix}`;
  const fs = await filesystem(Object.fromEntries(Array.from({ length: width }, (_, index) =>
    [[`${left}/${index}`, "same\n"], [`${right}/${index}`, "same\n"]]).flat()));
  t.after(() => fs.destroy());
  const controller = new AbortController();
  let injected = false;
  let live = 0, peak = 0, pending = 0, opened = 0, closed = 0, writes = 0;
  const anonymous = new Set<unknown>();
  const create = fs.createAnonymous!, write = fs.write!, release = fs.release;
  fs.createAnonymous = async (...args) => {
    const entry = await create(...args); anonymous.add(entry.fh); opened++; return entry;
  };
  fs.write = async (...args) => {
    if (anonymous.has(args[1])) {
      writes++; assert.ok(args[3].length <= 16384);
      if (outcome === "write") { injected = true; throw new Error("pending write failed"); }
      if (outcome === "cancel") { injected = true; controller.abort(new Error("pending cancelled")); }
    }
    return write(...args);
  };
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
    if (anonymous.delete(args[1])) closed++;
    return release(...args);
  });
  const push = Array.prototype.push;
  Array.prototype.push = function (this: unknown[], ...items: unknown[]) {
    const length = push.apply(this, items);
    if (items.some(item => typeof item === "object" && item !== null && "nested" in item && "left" in item && "right" in item))
      pending = Math.max(pending, length);
    return length;
  };
  t.after(() => { Array.prototype.push = push; });
  const stores = new Set<PagedStorage>(), allocate = PagedStorage.prototype.allocate;
  t.mock.method(PagedStorage.prototype, "allocate", function (this: PagedStorage, length: number) {
    stores.add(this); return allocate.call(this, length);
  });
  let stderr = "";
  const running = createDiffCommand().execute({
    command: "diff", args: ["-rq", left, right], fs, cwd: "/work", env: {},
    signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      if (outcome === "denied" && bytes > 38000) { injected = true; throw new Error("pending admission denied"); }
      assert.ok(live + bytes <= 512 * 1024, "finite shared memory admission");
      live += bytes; peak = Math.max(peak, live);
      return () => { live -= bytes; };
    } },
  });
  if (outcome === "cancel") await assert.rejects(async () => running, error => error === controller.signal.reason);
  else assert.equal((await running).exitCode, outcome === "success" ? 0 : 2, stderr);
  assert.equal(injected, outcome !== "success");
  assert.ok(pending <= 1, `retained ${pending} pending pairs on the heap`);
  if (outcome !== "denied") assert.ok(peak > 0);
  if (width === 32 && outcome !== "denied") { assert.ok(opened > 0, "pending paths spill to caller storage"); assert.ok(writes > 0); }
  assert.equal(opened, closed);
  assert.equal(live, 0);
  for (const store of stores) assert.equal(Reflect.get(store, "pages").size, 0);
});

test("stored pending pairs preserve depth-first case matching, starting file and exclusions", async () => {
  const result = await run("diff", ["-rq", "--ignore-file-name-case", "-S", "a", "-x", "*.tmp", "left", "right"], {
    files: {
      "left/0": "old\n", "right/0": "new\n",
      "left/a/0": "old\n", "right/a/0": "new\n",
      "left/a/skip.tmp": "old\n", "right/a/skip.tmp": "new\n",
      "left/B": "old\n", "right/B": "new\n", "left/b": "old\n", "right/c": "new\n",
      "left/z": "old\n", "right/z": "new\n",
    },
  });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stdout, "Files left/a/0 and right/a/0 differ\nFiles left/B and right/B differ\nOnly in left: b\nOnly in right: c\nFiles left/z and right/z differ\n");
  await result.fs.destroy();
});

for (const maxFiles of [3, 4]) test(`stored pending siblings retain maxFiles admission: ${maxFiles}`, async () => {
  const result = await run("diff", ["-rq", "left", "right"], {
    files: { "left/a/inside": "same\n", "right/a/inside": "same\n", "left/z": "same\n", "right/z": "same\n" },
    options: { maxFiles },
  });
  assert.equal(result.exitCode, maxFiles === 4 ? 0 : 2, result.stderr);
  assert.equal(result.stdout, "");
  if (maxFiles === 3) assert.equal(result.stderr, "diff: EFBIG: file too large, readdir\n");
  await result.fs.destroy();
});

for (const depth of [8, 32]) test(`stored ancestry stays within shared memory at depth ${depth}`, async t => {
  const path = Array.from({ length: depth }, () => "directory".repeat(10)).join("/");
  const fs = await filesystem({ [`left/${path}/file`]: "same\n", [`right/${path}/file`]: "same\n" });
  t.after(() => fs.destroy());
  let live = 0, opened = 0, closed = 0;
  const create = fs.createAnonymous!, release = fs.release, handles = new Set<unknown>();
  fs.createAnonymous = async (...args) => {
    const entry = await create(...args); handles.add(entry.fh); opened++; return entry;
  };
  t.mock.method(fs, "release", async (...args: Parameters<typeof release>) => {
    if (handles.delete(args[1])) closed++;
    return release(...args);
  });
  let stderr = "";
  const result = await createDiffCommand().execute({
    command: "diff", args: ["-rq", "left", "right"], fs, cwd: "/work", env: {},
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      assert.ok(live + bytes <= 512 * 1024, "ancestry shares a finite memory budget");
      live += bytes; return () => { live -= bytes; };
    } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(opened > 0, "ancestry spills through the injected filesystem");
  assert.equal(opened, closed);
  assert.equal(live, 0);
});
