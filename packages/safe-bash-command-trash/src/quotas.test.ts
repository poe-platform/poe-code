import assert from "node:assert/strict";
import test from "node:test";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createTrashCommand, type TrashLimits } from "./index.js";

async function list(count: number, path: string, limits?: Partial<TrashLimits>) {
  let bytes = 0, stderr = "";
  const result = await createTrashCommand({
    backend: {
      async put() {}, async restore() {},
      async list() { return Array.from({ length: count }, () => ({ item: "id", path, deletionDate: "2026-01-01T00:00:00" })); },
    },
    ...(limits === undefined ? {} : { limits }),
  }, "trash-list").execute({
    command: "trash-list", args: [], cwd: "/", env: {}, fs: {} as CommandContext["fs"],
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(chunk) { bytes += chunk.length; } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, bytes, stderr };
}

test("omitted trash quotas allow more than 10000 items and 16 MiB of output", async () => {
  assert.equal((await list(10_001, "/a")).exitCode, 0);
  const result = await list(1, "/" + "a".repeat(16 * 1024 * 1024));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.bytes > 16 * 1024 * 1024);
});

test("trash accepts Infinity and still enforces finite caller limits", async () => {
  assert.equal((await list(1, "/a", { maxItems: Infinity, maxOutputBytes: Infinity })).exitCode, 0);
  assert.equal((await list(2, "/a", { maxItems: 1 })).exitCode, 1);
  assert.equal((await list(1, "/a", { maxOutputBytes: 1 })).exitCode, 1);
});
