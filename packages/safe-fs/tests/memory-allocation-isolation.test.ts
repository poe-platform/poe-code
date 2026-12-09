import { expect, test, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { createTrackedMemoryFuseFileSystem, memoryUsage } from "./helpers/memory-ledger.js";

for (const size of [64, 65536]) {
  test.each(["remove", "replace"])(`released ${size}-byte buffers stay isolated after %s`, async action => {
    const first = createMemoryFuseFileSystem();
    const second = createMemoryFuseFileSystem();
    onTestFinished(async () => { await first.destroy(); await second.destroy(); });
    await writeFuseFile(first, "/secret", new Uint8Array(size).fill(17));
    const oldView = await readFuseFile(first, "/secret");
    if (action === "remove") await removeFusePath(first, "/secret");
    else await writeFuseFile(first, "/secret", new Uint8Array(size + 1));
    await writeFuseFile(second, "/secret", new Uint8Array(size).fill(93));
    const newView = await readFuseFile(second, "/secret");
    expect(oldView.buffer).not.toBe(newView.buffer);
    expect(new Uint8Array(oldView.buffer).includes(93)).toBe(false);
    oldView.fill(42);
    expect(await readFuseFile(second, "/secret")).toEqual(new Uint8Array(size).fill(93));
  });
}

test("small append writes reuse their admitted capacity within one filesystem", async () => {
  for (const options of [{}, { maxRetainedBytes: 100, maxFileBytes: 128 }]) {
    const fs = createTrackedMemoryFuseFileSystem(options);
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/f", Uint8Array.of(1), { flag: "a" });
    const before = memoryUsage(fs);
    await writeFuseFile(fs, "/f", Uint8Array.of(2), { flag: "a" });
    expect(memoryUsage(fs)).toEqual(before);
    expect(await readFuseFile(fs, "/f")).toEqual(Uint8Array.of(1, 2));
  }
});
