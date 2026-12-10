import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { readFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";

for (const kind of ["direct", "scoped"] as const) {
  for (const wholeFile of [false, true]) {
    for (const outcome of ["success", "failure"] as const) {
      test(`${kind} ${wholeFile ? "file" : "stream"} read aborts promptly and cleans up after late ${outcome}`, async () => {
        const backing = createMemoryFuseFileSystem();
        await writeFuseFile(backing, "/file", Uint8Array.of(42));
        const started = Promise.withResolvers<void>();
        const pending = Promise.withResolvers<void>();
        const cleaned = Promise.withResolvers<void>();
        let retained = 0, releases = 0, readSettled = false;
        const core = {
          ...backing,
          async lookup(...args: Parameters<typeof backing.lookup>) {
            const entry = await backing.lookup(...args);
            retained++;
            return entry;
          },
          async read(...args: Parameters<typeof backing.read>) {
            started.resolve();
            try {
              await pending.promise;
              return await backing.read(args[0], args[1], args[2], args[3]);
            } finally { readSettled = true; }
          },
          async release(...args: Parameters<typeof backing.release>) {
            assert.equal(readSettled, true, "release must retain an admitted read's descriptor");
            releases++;
            await backing.release(...args);
          },
          async forget(...args: Parameters<typeof backing.forget>) {
            retained -= args[1];
            await backing.forget(...args);
            if (retained === 0) cleaned.resolve();
          },
        };
        const filesystem = kind === "scoped"
          ? scopeFuseFileSystem(core, () => {}, new AbortController().signal) : core;
        const controller = new AbortController();
        const reading = wholeFile
          ? readFuseFile(filesystem, "/file", { signal: controller.signal })
          : readFuseFileStream(filesystem, "/file", { signal: controller.signal }).next();
        let settled = false;
        void reading.then(() => { settled = true; }, () => { settled = true; });
        await started.promise;
        const reason = outcome === "failure" ? 0 : new Error("stop read");
        try {
          controller.abort(reason);
          await new Promise<void>(resolve => setImmediate(resolve));
          assert.equal(settled, true, "caller must settle before the provider's blocked read");
          await assert.rejects(reading, error => error === reason);
          assert.equal(releases, 0);
          assert.ok(retained > 0);
          if (outcome === "failure") pending.reject(new Error("late provider failure"));
          else pending.resolve();
          await cleaned.promise;
          assert.equal(releases, 1);
          assert.equal(retained, 0);
        } finally {
          pending.resolve();
          await reading.catch(() => {});
          await cleaned.promise;
          if (kind === "scoped") await filesystem.destroy();
          await backing.destroy();
        }
      }, 2000);
    }
  }
}
