import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "./shared.js";

test("budgets retain no listeners and observe cancellation", async () => {
  const controller = new AbortController();
  const context = { signal: controller.signal, args: [], fs: createMemoryFuseFileSystem() } as unknown as CommandContext;
  const budget = new Budget(context, {});
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  const reason = new Error("cancel");
  controller.abort(reason);
  assert.throws(() => budget.step(), error => error === reason);
  await budget.close();
  assert.equal(getEventListeners(controller.signal, "abort").length, 0);
});
