import assert from "node:assert/strict";
import { createHook } from "node:async_hooks";
import { test } from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

test("directory stack formatting creates promises per batch", async context => {
  const counts: number[] = [];
  for (const length of [128, 4096]) {
    const directoryStack = Array.from({ length: 4 }, (_, index) => `/${"a".repeat(length)}${index}`);
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    let promises = 0;
    const hook = createHook({ init(_id, type) { if (type === "PROMISE") promises++; } });
    try {
      hook.enable();
      const result = await shell.exec("dirs -l", { state: { cwd: "/", directoryStack } });
      hook.disable();
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `/ ${directoryStack.join(" ")}\n`);
      counts.push(promises);
    } finally { hook.disable(); await shell.dispose(); }
  }
  context.diagnostic(`promise counts: ${counts.join(", ")}`);
  assert.ok(counts[1]! - counts[0]! < 4096, `per-character promises: ${counts.join(", ")}`);
});

test("directory stack batches preserve Unicode, HOME abbreviation and verbose indices", async context => {
  const home = "/home/é";
  const directoryStack = Array.from({ length: 12 }, (_, index) => `${home}/${"a".repeat(125)}🙂${"é".repeat(750)}${index}`);
  const abbreviated = ["/", ...directoryStack.map(entry => `~${entry.slice(home.length)}`)];
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { HOME: home } });
  context.after(() => shell.dispose());
  for (const [command, expected] of [
    ["dirs", abbreviated.join(" ") + "\n"],
    ["dirs -p", abbreviated.join("\n") + "\n"],
    ["dirs -v", abbreviated.map((entry, index) => `${String(index).padStart(2, " ")}  ${entry}\n`).join("")],
    ["dirs -l", ["/", ...directoryStack].join(" ") + "\n"],
    ["dirs -v +10", `10  ${abbreviated[10]}\n`],
  ] as const) {
    const chunks: Uint8Array[] = [];
    const result = await shell.exec(command, {
      state: { cwd: "/", directoryStack },
      stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.concat(chunks).toString(), expected);
    assert.ok(chunks.every(chunk => chunk.byteLength <= 16_384));
    assert.ok(chunks.every(chunk => !new TextDecoder().decode(chunk).includes("�")));
  }
});

for (const [budget, overhead, diagnostic] of [
  ["maxDirectoryStackOutputBytes", 0, "display byte limit exceeded"],
  ["maxCdWork", 10, "helper work limit exceeded"],
] as const) test(`directory stack ${budget} counts whole UTF-8 code points at chunk boundaries`, async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const entry = "a".repeat(16_383) + "🙂é";
  for (const limit of [16_383, 16_384, 16_386, 16_387, 16_389, 16_390]) {
    const result = await shell.exec("dirs -l +1", {
      state: { cwd: "/", directoryStack: [entry] },
      limits: { [budget]: limit + overhead },
    });
    assert.equal(result.exitCode, limit === 16_390 ? 0 : 1);
    assert.equal(result.stdout, limit === 16_390 ? entry + "\n" : limit >= 16_387 ? "a".repeat(16_383) : "");
    assert.equal(result.stderr, limit === 16_390 ? "" : `shell: line 1: dirs: ${diagnostic}\n`);
  }
});

test("directory stack formatting yields for cancellation before writing a long entry", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  context.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "directory stack formatting" });
  let timer: NodeJS.Immediate | undefined;
  let writes = 0;
  shell.use((command, next) => {
    if (command.command === "dirs") timer = setImmediate(() => controller.abort(reason));
    return next();
  });
  try {
    await assert.rejects(shell.exec("dirs -l +1", {
      state: { cwd: "/", directoryStack: ["a".repeat(32_768)] },
      signal: controller.signal,
      stdout: { async write() { writes++; } },
    }), error => error === reason);
    assert.equal(writes, 0);
  } finally { clearImmediate(timer); }
});
