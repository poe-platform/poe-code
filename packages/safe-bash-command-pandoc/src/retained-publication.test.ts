import {expect, it, vi} from "vitest";
import {MemoryFileSystem} from "@poe-code/safe-fs/fs/memory";
import {convertToOutput} from "./engine.js";
import {createFileOutput} from "./file-output.js";
const encoder = new TextEncoder();

it.each([["json", "odt"], ["csv", "odt"], ["json", "rtf"], ["csv", "rtf"], ["json", "latex"], ["csv", "latex"], ["json", "rst"], ["csv", "rst"], ["json", "gfm"], ["json", "commonmark"], ["json", "json"], ["json", "plain"], ["json", "html"], ["csv", "json"], ["csv", "plain"], ["csv", "html"], ["csv", "html5"]]
  .flatMap(([from, to]) => ["failure", "cancel"].map(mode => ({from: from!, to: to!, mode}))))(
  "keeps atomic $from to $to output uncommitted on source retirement $mode", async ({from, to, mode}) => {
    const fs = new MemoryFileSystem(), nativeFs = fs.fuse!, controller = new AbortController();
    await fs.mkdir("/spill"); await fs.writeFile("/result", encoder.encode("original"));
    const original = await nativeFs.lookup(nativeFs.root, encoder.encode("result"));
    let emitted = false, opened = 0, live = 0, cleanupFailures = 0;
    const open = nativeFs.createAnonymous!.bind(nativeFs);
    const ordinals = new WeakMap<object, number>();
  const nativeClose = nativeFs.release.bind(nativeFs);
  vi.spyOn(nativeFs, "createAnonymous").mockImplementation(async (...args) => {
    const handle = await open(...args);
    live++;
    ordinals.set(handle.fh, ++opened);
    return handle;
  });
  vi.spyOn(nativeFs, "release").mockImplementation(async (...args) => { const ordinal = ordinals.get(args[1])!;
        try {await nativeClose(...args);} finally {live--;}
        if (ordinal === 1 && emitted) {
          cleanupFailures++;
          if (mode === "cancel") controller.abort();
          else throw new Error("Retained source retirement failed");
        }
      });
    const output = createFileOutput(nativeFs, "/result", {expected: original.attr.revision!, parent: nativeFs.root, maxBytes: 1048576});
    const write = output.write.bind(output);
    vi.spyOn(output, "write").mockImplementation(async (...args) => {await write(...args); emitted = true;});
    const commit = vi.spyOn(output, "close"), abort = vi.spyOn(output, "abort");
    const text = "x".repeat(65536);
    const bytes = encoder.encode(from === "csv" ? "head\n" + text : JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "CodeBlock", c: [["",[],[]], text]}]}));
    await expect(convertToOutput([{bytes}], {from, to, ...(to === "html5" ? {standalone: true} : {})}, {signal: controller.signal, workingFiles: {fs: nativeFs, directory: "/spill", cacheBytes: 16384}, output}))
      .rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"});
    expect(emitted).toBe(true); expect(cleanupFailures).toBe(1);
    expect(commit).not.toHaveBeenCalled(); expect(abort).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(await fs.readFile("/result"))).toBe("original");
    expect(live).toBe(0); expect(await fs.readdir("/spill")).toEqual([]);
    await nativeFs.forget(original.ino, 1);
  }
);
