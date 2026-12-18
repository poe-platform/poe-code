import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

const cases = [
  { name: "stdout", program: "1", args: [], destination: "stdout" },
  { name: "help stdout", program: "", args: ["--help"], destination: "stdout" },
  { name: "arithmetic stderr", program: "1/0", args: [], destination: "stderr" },
  { name: "usage stderr", program: "", args: ["--invalid"], destination: "stderr" },
  { name: "parser stderr", program: "@", args: [], destination: "stderr" },
  { name: "warning stderr", program: "ibase=1", args: [], destination: "stderr" },
] as const;

for (const { name, program, args, destination } of cases) {
  for (const completion of ["resolve", "reject", "abort then resolve", "abort then reject"] as const) {
    test(`bc ${name} preserves backpressure and handles ${completion}`, async (t) => {
      const controller = new AbortController();
      const reason = { cancelled: true };
      const failure = new DOMException("sink failed", "AbortError");
      let resolveWrite!: () => void;
      let rejectWrite!: (reason: unknown) => void;
      const pending = new Promise<void>((resolve, reject) => {
        resolveWrite = resolve;
        rejectWrite = reject;
      });
      let startWrite!: () => void;
      const started = new Promise<void>(resolve => { startWrite = resolve; });
      const write = t.mock.fn(() => { startWrite(); return pending; });
      const otherWrite = t.mock.fn(async () => {});
      let settled = false;
      const execution = Promise.resolve(createBcCommand().execute({
        command: "bc", args: createCommandArguments([...args]).args, cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(program), signal: controller.signal,
        stdout: { write: destination === "stdout" ? write : otherWrite },
        stderr: { write: destination === "stderr" ? write : otherWrite },
      })).then(
        result => { settled = true; return result; },
        error => { settled = true; throw error; },
      );
      const aborted = completion.startsWith("abort");
      const checked = aborted || completion === "reject"
        ? assert.rejects(execution, error => error === (aborted ? reason : failure))
        : execution.then(result => assert.equal(result.exitCode, name === "usage stderr" ? 2 : 0));
      // Attach a handler immediately, including if an assertion below fails.
      void checked.catch(() => {});
      try {
        await started;
        await setImmediate();
        assert.equal(settled, false, "execution must wait for the sink");
        if (aborted) {
          controller.abort(reason);
          await setImmediate();
          assert.equal(settled, true, "cancellation must settle before releasing the sink");
          await checked;
          assert.equal(getEventListeners(controller.signal, "abort").length, 0);
        }
        if (completion.endsWith("reject")) rejectWrite(failure);
        else resolveWrite();
        await checked;
        await setImmediate();
        assert.equal(getEventListeners(controller.signal, "abort").length, 0);
        assert.equal(write.mock.callCount(), 1);
        assert.equal(otherWrite.mock.callCount(), 0);
      } finally {
        resolveWrite();
        await checked.catch(() => {});
      }
    });
  }
}
