import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { wavAst } from "@poe-code/mp4-ast";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeSourceChunks } from "./media.js";
import { formatTaggedRows } from "./tag-format.js";

// PCM16 WAV with INFO title/artist/custom tags and 200 bytes of silence.
const bytes = Buffer.from("524946462401000057415645666d74201000000001000100401f0000803e0000020010004c49535430000000494e464f494e414d05000000536f6e670000494152540500000042616e6400005874726107000000437573746f6d000064617461c8000000" + "00".repeat(200), "hex");

for (const mode of ["never", "0", "auto", "always"]) for (const explicit of [false, true]) {
  it(`applies optional fields to selected WAV tags: ${mode}, explicit=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.wav", bytes);
    const args = ["-v", "error", "-show_optional_fields", mode,
      "-show_entries", "format=nb_streams:format_tags=title", "-of", "json",
      ...(explicit ? ["-f", "wav"] : []), "/in.wav"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { [Symbol.asyncIterator]() { throw new Error("must read the mounted file"); } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    const expected = { format: { nb_streams: 1, tags: mode === "never" || mode === "0" ? {} : { title: "Song" } } };
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual(expected);
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    expect(await readFuseFile(fs, "/in.wav")).toEqual(new Uint8Array(bytes));
  });
}

for (const writer of ["json", "csv", "compact", "default", "flat", "ini", "xml"]) {
  for (const selection of [false, true]) {
    it(`omits lazy stream and format tags without reading them: ${writer}, selection=${selection}`, async () => {
      const title = { kind: "text" as const, chunks() { throw new Error("omitted tag must not be read"); } };
      const base = wavAst().probe(bytes);
      const tags = { title, artist: "Band" };
      let output = "";
      for await (const chunk of formatFfprobeSourceChunks({
        ...base, streams: [{ ...base.streams[0]!, tags }], format: { ...base.format, tags }
      }, {
        printFormat: writer, showOptionalFields: "never",
        ...(selection ? { showEntries: "stream=index:stream_tags=title:format=nb_streams:format_tags=title" } : {}),
        showStreams: true, showFormat: true, showPackets: false, showFrames: false,
        showChapters: false, showPrograms: false
      })) output += chunk;
      expect(output).not.toContain("Band");
      expect(tags).toEqual({ title, artist: "Band" });
      if (writer === "json") {
        expect(JSON.parse(output)).toMatchObject({ streams: [{ index: 0, tags: {} }], format: { nb_streams: 1, tags: {} } });
      }
      if (selection && writer === "csv") expect(output).toBe("stream,0,\nformat,1,\n");
      if (selection && writer === "compact") expect(output).toBe("stream|index=0|\nformat|nb_streams=1|\n");
    });
  }
}

for (const writer of ["json", "csv", "compact", "default", "flat", "ini"]) {
  it(`omits stored tags without opening their iterator: ${writer}`, async () => {
    async function* rows() {
      yield { section: "format", row: { tags: {} }, tags: {
        count: 1, entries() { throw new Error("omitted tags must not be read"); }
      } };
    }
    let output = "";
    for await (const chunk of formatTaggedRows(rows(), ["-show_optional_fields", "never",
      "-show_entries", "format_tags=title", "-of", writer, "/in.wav"])) output += chunk;
    if (writer === "json") expect(JSON.parse(output)).toEqual({ format: { tags: {} } });
    if (writer === "csv") expect(output).toBe("format,\n");
    if (writer === "compact") expect(output).toBe("format|\n");
  });
}
