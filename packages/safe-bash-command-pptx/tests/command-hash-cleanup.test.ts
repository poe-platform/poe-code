import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {RustHash} from "safe-bash-checksum-engine";
import {createPptxCommandEngine} from "../src/command-engine.js";

for (const args of [["text", "get", "/deck.pptx"], ["media", "list", "/deck.pptx"],
  ["media", "extract", "/deck.pptx", "--output-dir", "/media"]]) {
  for (const cancel of [false, true]) it(`releases streaming fingerprint state for ${args.slice(0, 2).join(" ")}; cancel=${cancel}`, async () => {
    const controller = new AbortController(), fs = createMemoryFuseFileSystem();
    const destroyed: RustHash[] = [], destroy = RustHash.prototype.destroy;
    const spy = vi.spyOn(RustHash.prototype, "destroy").mockImplementation(function(this: RustHash) {
      destroy.call(this);
      destroyed.push(this);
    });
    let closed = false;
    try {
      const execution = createPptxCommandEngine().execute({
        args: args.map(arg => new TextEncoder().encode(arg)), signal: controller.signal,
        readInput: async () => { throw new Error("buffered input forbidden"); },
        streaming: {
          workingStorage: {fs, directory: "/", cacheBytes: 16384},
          openInput: async () => ({size: 3, async read() { throw new Error("archive reads forbidden"); },
            async *stream() {
              try {
                yield Uint8Array.of(1, 2, 3);
                if (cancel) { controller.abort(); yield new Uint8Array(); }
                else throw new Error("input failed");
              } finally { closed = true; }
            }}),
          stdout: {async write() { throw new Error("unexpected output"); }},
          stderr: {async write() { throw new Error("unexpected diagnostics"); }}
        }
      });
      expect((await execution).exitCode).toBe(cancel ? 130 : 3);
      expect(closed).toBe(true);
      expect(destroyed).toHaveLength(1);
      expect(() => destroyed[0]!.update(new Uint8Array())).toThrow("finalized or destroyed");
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } finally { spy.mockRestore(); }
  });
}
