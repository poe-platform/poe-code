import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeSourceChunks } from "./media.js";

const bytes = new TextEncoder().encode(";FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=One\n");
const chapter = {
  id: 0, time_base: "1/1000", start: 0, start_time: "0.000000",
  end: 1000, end_time: "1.000000", tags: { title: "One" }
};
const fields = "id=0\ntime_base=1/1000\nstart=0\nstart_time=0.000000\nend=1000\nend_time=1.000000\n";
const attributes = 'id="0" time_base="1/1000" start="0" start_time="0.000000" end="1000" end_time="1.000000"';
const writers = {
  default: {
    prefix: "[CHAPTER]\n", suffix: "[/CHAPTER]\n",
    id: "id=0\n", time: "start_time=0.000000\n", fields,
    tagged: "id=0\nTAG:title=One\n", full: fields + "TAG:title=One\n"
  },
  ini: {
    prefix: "# ffprobe output\n\n[chapters.chapter.0]\n", suffix: "",
    id: "id=0\n", time: "start_time=0.000000\n", fields,
    tagged: "id=0\n\n[chapters.chapter.0.tags]\ntitle=One\n",
    full: fields + "\n[chapters.chapter.0.tags]\ntitle=One\n"
  },
  xml: {
    prefix: '<?xml version="1.0" encoding="UTF-8"?>\n<ffprobe>\n    <chapters>\n',
    suffix: "    </chapters>\n</ffprobe>\n",
    id: '        <chapter id="0"/>\n', time: '        <chapter start_time="0.000000"/>\n',
    fields: `        <chapter ${attributes}/>\n`,
    tagged: '        <chapter id="0">\n            <tags>\n                <tag key="title" value="One"/>\n            </tags>\n        </chapter>\n',
    full: `        <chapter ${attributes}>\n            <tags>\n                <tag key="title" value="One"/>\n            </tags>\n        </chapter>\n`
  }
};

for (const [writer, output] of Object.entries(writers)) {
  it.each([
    [["-show_entries", "chapter=id"], output.id],
    [["-show_entries", "chapter=start_time"], output.time],
    [["-show_entries", "chapter:chapter_tags="], output.fields],
    [["-show_entries", "chapter=id:chapter_tags=title"], output.tagged],
    [["-show_chapters"], output.full]
  ])(`projects ${writer} chapters before rendering: %j`, async (selection, body) => {
    const args = ["-v", "error", ...selection, "-of", writer, "-"];
    let stdout = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { throw new Error(new TextDecoder().decode(chunk)); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stdout).toBe(output.prefix + body + output.suffix);
  });

  it.each(["chapter=id", "chapter=start_time", "chapter:chapter_tags=", "chapter=id:chapter_tags=title"])(
    `does not read excluded source tags in ${writer}: %s`, async showEntries => {
      let retired = false;
      async function* chapters() {
        try {
          yield { ...chapter, tags: { title: "One", excluded: { kind: "text" as const, chunks() {
            throw new Error("Excluded tag must not be read");
          } } } };
        } finally { retired = true; }
      }
      let stdout = "";
      for await (const chunk of formatFfprobeSourceChunks({ streams: [], chapters: chapters() }, {
        printFormat: writer, showEntries, showFormat: false, showStreams: false,
        showPackets: false, showFrames: false, showChapters: false, showPrograms: false
      })) stdout += chunk;
      const body = showEntries === "chapter=id" ? output.id : showEntries === "chapter=start_time" ? output.time
        : showEntries === "chapter:chapter_tags=" ? output.fields : output.tagged;
      expect(stdout).toBe(output.prefix + body + output.suffix);
      expect(retired).toBe(true);
    }
  );
}

it("shares chapter projection with the synchronous command and other text writers", () => {
  for (const [writer, expected] of [
    ["default", "[CHAPTER]\nid=0\n[/CHAPTER]\n"],
    ["csv", "chapter,0\n"], ["compact", "chapter|id=0\n"], ["flat", "chapters.chapter.0.id=0\n"]
  ] as const) expect(evalSyncFfprobe(bytes, ["-show_entries", "chapter=id", "-of", writer, "-"])).toBe(expected);
});
