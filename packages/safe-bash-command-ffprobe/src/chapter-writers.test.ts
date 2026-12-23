import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeSourceChunks } from "./media.js";
import { writeProbeOutput } from "./probe-output.js";

const bytes = new TextEncoder().encode(`;FFMETADATA1
[CHAPTER]
TIMEBASE=1/1000
START=0
END=1000
title=One
[CHAPTER]
TIMEBASE=1/1000
START=1000
END=2000
title=Two
`);
const chapters = [
  { id: 0, time_base: "1/1000", start: 0, start_time: "0.000000", end: 1000, end_time: "1.000000", tags: { title: "One" } },
  { id: 1, time_base: "1/1000", start: 1000, start_time: "1.000000", end: 2000, end_time: "2.000000", tags: { title: "Two" } }
];
const outputs = {
  csv: "chapter,0,1/1000,0,0.000000,1000,1.000000,One\nchapter,1,1/1000,1000,1.000000,2000,2.000000,Two\n",
  compact: "chapter|id=0|time_base=1/1000|start=0|start_time=0.000000|end=1000|end_time=1.000000|tag:title=One\nchapter|id=1|time_base=1/1000|start=1000|start_time=1.000000|end=2000|end_time=2.000000|tag:title=Two\n",
  flat: `chapters.chapter.0.id=0
chapters.chapter.0.time_base="1/1000"
chapters.chapter.0.start=0
chapters.chapter.0.start_time="0.000000"
chapters.chapter.0.end=1000
chapters.chapter.0.end_time="1.000000"
chapters.chapter.0.tags.title="One"
chapters.chapter.1.id=1
chapters.chapter.1.time_base="1/1000"
chapters.chapter.1.start=1000
chapters.chapter.1.start_time="1.000000"
chapters.chapter.1.end=2000
chapters.chapter.1.end_time="2.000000"
chapters.chapter.1.tags.title="Two"
`
};

for (const writer of ["csv", "compact", "flat", "json"] as const) {
  it(`writes FFmetadata chapters with ${writer}`, async () => {
    let output = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(["-v", "error", "-show_chapters", "-of", writer, "-"]),
      cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
    });
    expect(result.exitCode).toBe(0);
    if (writer === "json") expect(JSON.parse(output)).toEqual({ chapters });
    else expect(output).toBe(outputs[writer]);
  });
}

it("shares chapter rendering with the synchronous command and flat writer options", () => {
  expect(evalSyncFfprobe(bytes, ["-show_chapters", "-of", "flat=h=0:s=_", "-"]))
    .toBe(outputs.flat.replaceAll("chapters.", "").replaceAll("chapter.0.", "chapter_0_").replaceAll("chapter.1.", "chapter_1_").replaceAll("tags.title", "tags_title"));
});

// Recorded FFprobe 7.0.2 output for two chapters, including an empty projection.
it.each([
  ["csv", "chapter=missing", "chapter,\nchapter,\n"],
  ["compact", "chapter=missing", "chapter|\nchapter|\n"],
  ["csv=s=;", "chapter=missing", "chapter;\nchapter;\n"],
  ["compact=s=;", "chapter=missing", "chapter;\nchapter;\n"],
  ["csv=p=0", "chapter=missing", "\n\n"],
  ["compact=p=0", "chapter=missing", "\n\n"],
  ["csv=s=;:p=0", "chapter=missing", "\n\n"],
  ["compact=s=;:p=0", "chapter=missing", "\n\n"],
  ["csv", "chapter=", ""],
  ["compact", "chapter=", ""],
  ["csv", "chapter=id", "chapter,0\nchapter,1\n"],
  ["compact", "chapter=id", "chapter|id=0\nchapter|id=1\n"]
])("preserves chapter row separators with %s and %s", async (printFormat, showEntries, expected) => {
  let output = "";
  for await (const part of formatFfprobeSourceChunks({ streams: [], chapters }, {
    printFormat, showEntries, showChapters: false, showFormat: false, showStreams: false,
    showPackets: false, showFrames: false, showPrograms: false
  })) output += part;
  expect(output).toBe(expected);
});

it("shares empty chapter row rendering with the synchronous command", () => {
  expect(evalSyncFfprobe(bytes, ["-show_entries", "chapter=missing", "-of", "csv", "-"]))
    .toBe("chapter,\nchapter,\n");
});

for (const printFormat of ["csv", "compact", "flat", "default", "ini", "xml"]) {
  for (const mode of ["limit", "cancel"]) {
    it(`retires lazy ${printFormat} chapters before publication on ${mode}`, async () => {
      const controller = new AbortController();
      let read = 0, retired = false, published = 0;
      async function* rows() {
        try {
          for (const chapter of chapters) {
            read++;
            if (mode === "cancel") controller.abort(new Error("cancelled chapter"));
            yield chapter;
          }
        } finally { retired = true; }
      }
      const budget = new MediaBudgetTracker({ maxOutputBytes: printFormat === "xml" ? 100 : printFormat === "ini" ? 48 : 8 });
      const parts = formatFfprobeSourceChunks({ streams: [], chapters: rows() }, {
        printFormat, showChapters: true, showFormat: false, showStreams: false,
        showPackets: false, showFrames: false, showPrograms: false
      }, undefined, controller.signal);
      expect(read).toBe(0);
      await expect(writeProbeOutput({
        command: "ffprobe", ...createCommandArguments([]), cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), signal: controller.signal,
        stdin: { async *[Symbol.asyncIterator]() {} }, stderr: { async write() {} },
        stdout: { async write(chunk) { published += chunk.length; } }
      }, parts, total => budget.checkOutputBytes(total))).rejects.toThrow(mode === "limit" ? "maxOutputBytes" : "cancelled chapter");
      expect(read).toBe(1);
      expect(retired).toBe(true);
      expect(published).toBe(0);
    });
  }
}
