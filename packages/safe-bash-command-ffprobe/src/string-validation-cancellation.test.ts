import { expect, it, vi } from "vitest";
import { wavAst } from "@poe-code/mp4-ast";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { formatFfprobeSourceChunks } from "./media.js";
import { writeProbeOutput } from "./probe-output.js";

const base = wavAst().probe(encodeWav({ sampleRate: 8000, channels: [new Float64Array(1)] }));
const options = {
  printFormat: "json=sv=fail", showEntries: "format_tags=title", showFormat: true,
  showStreams: false, showPackets: false, showFrames: false, showChapters: false, showPrograms: false
};

for (const asynchronous of [false, true]) for (const outcome of ["abort", "abort with cleanup failure", "complete"]) {
  it(`${outcome} during ${asynchronous ? "async" : "sync"} string-validation preflight`, async () => {
    const controller = new AbortController(), reason = new Error("stop validation");
    const fs = createMemoryFuseFileSystem(), beforePublish = vi.fn(async () => {});
    const reads: number[] = [];
    let closed = 0, output = "";
    function* chunks() {
      const pass = reads.push(0) - 1;
      try {
        for (const part of ["a", "b", "c"]) {
          reads[pass] = reads[pass]! + 1;
          if (part === "b" && outcome !== "complete") controller.abort(reason);
          yield part;
        }
      } finally {
        closed++;
        // eslint-disable-next-line no-unsafe-finally -- Verify cleanup cannot replace the original abort.
        if (outcome === "abort with cleanup failure") throw new Error("cleanup failed");
      }
    }
    const title = {
      kind: "text" as const,
      chunks: () => asynchronous ? (async function* () { yield* chunks(); })() : chunks()
    };
    const write = vi.fn(async (bytes: Uint8Array) => { output += new TextDecoder().decode(bytes); });
    const pending = writeProbeOutput({
      command: "ffprobe", args: [], cwd: "/", env: {}, fs, signal: controller.signal,
      stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { write }, stderr: { async write() {} }
    }, formatFfprobeSourceChunks({ ...base, format: { ...base.format, tags: { title } } },
      options, undefined, controller.signal), () => {}, beforePublish);

    if (outcome === "complete") {
      await pending;
      expect(reads).toEqual([3, 3]);
      expect(closed).toBe(2);
      expect(beforePublish).toHaveBeenCalledTimes(1);
      expect(JSON.parse(output)).toEqual({ format: { tags: { title: "abc" } } });
    } else {
      await expect(pending).rejects.toBe(reason);
      expect(reads).toEqual([2]);
      expect(closed).toBe(1);
      expect(beforePublish).not.toHaveBeenCalled();
      expect(write).not.toHaveBeenCalled();
    }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  });
}
