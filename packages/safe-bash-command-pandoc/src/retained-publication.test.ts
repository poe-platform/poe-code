import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convertToOutput} from "./engine.js";
import {createFileOutput} from "./file-output.js";
const encoder = new TextEncoder();

it.each([["json", "odt"], ["csv", "odt"], ["json", "rtf"], ["csv", "rtf"], ["json", "latex"], ["csv", "latex"], ["json", "rst"], ["csv", "rst"], ["json", "gfm"], ["json", "commonmark"], ["json", "json"], ["json", "plain"], ["json", "html"], ["csv", "json"], ["csv", "plain"], ["csv", "html"], ["csv", "html5"]]
  .flatMap(([from, to]) => ["failure", "cancel"].map(mode => ({from: from!, to: to!, mode}))))(
  "keeps atomic $from to $to output uncommitted on source retirement $mode", async ({from, to, mode}) => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    await mkdirFusePath(fs, "/spill"); await writeFuseFile(fs, "/result", encoder.encode("original"));
    const original = await fs.lookup(fs.root, encoder.encode("result"));
    let emitted = false, opened = 0, live = 0, cleanupFailures = 0;
    const open = fs.createAnonymous!.bind(fs);
    const ordinals = new WeakMap<object, number>();
    const nativeClose = fs.release.bind(fs);
    vi.spyOn(fs, "createAnonymous").mockImplementation(async (...args) => {
      const handle = await open(...args);
      live++;
      ordinals.set(handle.fh, ++opened);
      return handle;
    });
    vi.spyOn(fs, "release").mockImplementation(async (...args) => {
      const ordinal = ordinals.get(args[1]);
      try { await nativeClose(...args); }
      finally { if (ordinal !== undefined) live--; }
      if (ordinal === 1 && emitted) {
        cleanupFailures++;
        if (mode === "cancel") controller.abort();
        else throw new Error("Retained source retirement failed");
      }
    });
    const output = createFileOutput(fs, "/result", {expected: original.attr.revision!, parent: fs.root, maxBytes: 1048576});
    const write = output.write.bind(output);
    vi.spyOn(output, "write").mockImplementation(async (...args) => {await write(...args); emitted = true;});
    const commit = vi.spyOn(output, "close"), abort = vi.spyOn(output, "abort");
    const text = "x".repeat(65536);
    const bytes = encoder.encode(from === "csv" ? "head\n" + text : JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "CodeBlock", c: [["",[],[]], text]}]}));
    await expect(convertToOutput([{bytes}], {from, to, ...(to === "html5" ? {standalone: true} : {})}, {signal: controller.signal, workingFiles: {fs, directory: "/spill", cacheBytes: 16384}, output}))
      .rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"});
    expect(emitted).toBe(true); expect(cleanupFailures).toBe(1);
    expect(commit).not.toHaveBeenCalled(); expect(abort).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(await readFuseFile(fs, "/result"))).toBe("original");
    expect(live).toBe(0); expect(await readFuseDirectory(fs, "/spill")).toEqual([]);
    await fs.forget(original.ino, 1);
  }
);
