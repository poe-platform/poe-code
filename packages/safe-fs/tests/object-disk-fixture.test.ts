import { afterEach, expect, it, vi } from "vitest";
import { vol } from "memfs";
import { createObjectFilePublicationConformanceCases } from "../src/testing/object-publication.js";
import { createDiskStagingFixture } from "./integration/object-staging-native.fixture.mjs";

vi.mock("node:fs/promises", async () => (await import("memfs")).fs.promises);
afterEach(() => vol.reset());

for (const entry of createObjectFilePublicationConformanceCases({
  createFixture() {
    vol.mkdirSync("/objects");
    return createDiskStagingFixture("/objects", { chunkBytes: 4, delayed: false, spill: true });
  },
  requireStaging: true,
})) it(entry.name, entry.run);

it("disk staging cleans every private page after repeated revisions", async () => {
  vol.mkdirSync("/objects");
  const backend = createDiskStagingFixture("/objects", { chunkBytes: 4, delayed: false, spill: true });
  const file = await backend.store.create!(backend.store.root, new TextEncoder().encode("file"), { flag: "wx", access: "readwrite" });
  const stage = await backend.store.createStaging!(file.ino, file.fh, { chunkBytes: 4, maxFileBytes: 16 });
  try {
    await stage.writePage(0n, Uint8Array.of(1, 2, 3, 4));
    await stage.writePage(0n, Uint8Array.of(5, 6, 7, 8));
    await stage.truncate(2n);
    expect(Array.from((await stage.readPage(0n))!)).toEqual([5, 6, 0, 0]);
    expect(vol.readdirSync("/objects/stage-1")).toHaveLength(3);
    await stage.close();
    expect(vol.readdirSync("/objects")).toEqual([]);
  } finally {
    await stage.close();
    await backend.store.release(file.ino, file.fh);
    await backend.store.forget(file.ino, 1);
    await backend.dispose();
  }
});
