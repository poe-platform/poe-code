import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { SourceAudioTags } from "./source-tags.js";

it("indexes tag spans without decoding unselected or replaced values", async () => {
  const bytes = new TextEncoder().encode("x".repeat(32768) + "Artist");
  const reads: number[] = [];
  const tags = new SourceAudioTags({ size: bytes.length, async read(offset, length) {
    reads.push(offset);
    return bytes.slice(offset, offset + length);
  } }, { fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: new AbortController().signal });
  try {
    await tags.add({ key: "title", offset: 0, length: 32768, encoding: 3, unsynchronized: false });
    await tags.add({ key: "artist", offset: 32768, length: 6, encoding: 3, unsynchronized: false });
    await tags.add({ key: "title", value: "Replacement" });
    const entries = [];
    for await (const entry of tags.entries()) entries.push(entry);
    expect(reads).toEqual([]);
    const actual: Record<string, string> = {};
    for (const entry of entries) {
      let value = "";
      for await (const part of entry.text()) value += part;
      actual[entry.key] = value;
    }
    expect(actual).toEqual({ title: "Replacement", artist: "Artist" });
    expect(reads.every(offset => offset >= 32768)).toBe(true);
  } finally { await tags.close(); }
});

it("checks cancellation when a retained value is selected", async () => {
  const controller = new AbortController();
  const tags = new SourceAudioTags({ size: 1, async read() { throw new Error("unexpected read"); } }, {
    fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, signal: controller.signal
  });
  try {
    await tags.add({ key: "title", offset: 0, length: 1, encoding: 3, unsynchronized: false });
    const { value: entry } = await tags.entries().next();
    controller.abort(new Error("cancelled selected tag"));
    await expect(entry!.text().next()).rejects.toThrow("cancelled selected tag");
  } finally { await tags.close(); }
});
