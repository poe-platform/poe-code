import { expect, it, vi } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createSyntheticMp4, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, createInputReader, evalSyncFfprobe } from "./media.js";

const wav = encodeWav({ sampleRate: 8000, channels: [new Float64Array(64)] });
const url = "https://media.example/audio.wav?token=one";

function context(args: string[], fetch?: typeof globalThis.fetch) {
  let output = "", diagnostic = "";
  const command: CommandContext = {
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, capabilities: { fetch }, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  };
  return { command, output: () => output, diagnostic: () => diagnostic };
}

for (const extra of [[], ["-f", "wav"], ["-show_packets"]]) it(`probes an authorized URL with ${extra.join(" ")}`, async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new Uint8Array(wav)));
  const run = context(["-of", "json", "-show_entries", "stream=codec_name,sample_rate,channels", ...extra, url], fetch);
  const result = await createFfprobeCommand().execute(run.command);
  expect(result.exitCode, run.diagnostic()).toBe(0);
  expect(JSON.parse(run.output()).streams).toEqual([{ codec_name: "pcm_s16le", sample_rate: "8000", channels: 1 }]);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(url, { signal: run.command.signal, redirect: "manual" });
  expect(await readFuseDirectory(run.command.fs, "/")).toEqual([]);
});

it("keeps local and file-prefixed inputs independent of networking", async () => {
  for (const input of ["/audio.wav", "file:https://media.example/audio.wav", "httpsx", "httpx"]) {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const run = context(["-of", "json", "-show_streams", input], fetch);
    const path = input.startsWith("file:") ? "/https:/media.example/audio.wav" : input.startsWith("/") ? input : `/${input}`;
    if (input.startsWith("file:")) await mkdirFusePath(run.command.fs, "/https:/media.example", { recursive: true });
    await writeFuseFile(run.command.fs, path, wav);
    expect((await createFfprobeCommand().execute(run.command)).exitCode, run.diagnostic()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  }
});

it("does not look up a network URL as a virtual file when networking is disabled", async () => {
  const run = context(["-of", "json", "-show_streams", url]);
  const lookup = vi.spyOn(run.command.fs, "lookup");
  expect((await createFfprobeCommand().execute(run.command)).exitCode).toBe(1);
  expect(run.output()).toBe("");
  expect(run.diagnostic()).toContain("Network media loading is not configured");
  expect(lookup).not.toHaveBeenCalled();
});

for (const status of [302, 404]) it(`rejects HTTP ${status} and cancels its body`, async () => {
  const cancel = vi.fn();
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new ReadableStream({ cancel }), { status, headers: { location: "https://other.example/a.wav" } }));
  const run = context(["-of", "json", "-show_streams", url], fetch);
  expect((await createFfprobeCommand().execute(run.command)).exitCode).toBe(1);
  expect(run.output()).toBe("");
  expect(run.diagnostic()).toContain(`HTTP ${status}`);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("charges remote bytes cumulatively with local bytes and cancels over-budget bodies", async () => {
  const cancel = vi.fn();
  const run = context([], async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(3)); }, cancel
  }, { highWaterMark: 0 })));
  await writeFuseFile(run.command.fs, "/prefix", new Uint8Array(2));
  const reader = createInputReader(run.command, new MediaBudgetTracker({ maxInputBytes: 4 }));
  await reader("/prefix");
  await expect(reader(url)).rejects.toThrow("maxInputBytes");
  expect(cancel).toHaveBeenCalledTimes(1);
});

for (const format of ["hls", "dash"]) it(`resolves remote ${format} resources relative to the manifest URL`, async () => {
  const input = `https://media.example/path/input.${format === "hls" ? "m3u8" : "mpd"}?token=one`;
  const manifest = format === "hls" ? "#EXTM3U\n#EXTINF:1,\n../clip.mp4?token=two\n#EXT-X-ENDLIST\n"
    : '<MPD mediaPresentationDuration="PT1S"><Period><AdaptationSet><Representation id="main"><BaseURL>../clip.mp4?token=two</BaseURL></Representation></AdaptationSet></Period></MPD>';
  const mp4 = createSyntheticMp4({ width: 32, height: 24, frameCount: 2, includeAudio: false });
  const fetch = vi.fn<typeof globalThis.fetch>(async target => {
    expect([input, "https://media.example/clip.mp4?token=two"]).toContain(target);
    return new Response(target === input ? manifest : new Uint8Array(mp4));
  });
  const run = context(["-of", "json", "-show_entries", "stream=codec_name,width,height", input], fetch);
  expect((await createFfprobeCommand().execute(run.command)).exitCode, run.diagnostic()).toBe(0);
  expect(JSON.parse(run.output()).streams).toEqual([{ codec_name: "h264", width: 32, height: 24 }]);
  expect(fetch.mock.calls.map(call => call[0])).toEqual([input, "https://media.example/clip.mp4?token=two"]);
});

it("rejects credentials before calling the host fetch", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const run = context(["-show_streams", "https://user:password@media.example/audio.wav"], fetch);
  expect((await createFfprobeCommand().execute(run.command)).exitCode).toBe(1);
  expect(run.diagnostic()).toContain("must not contain credentials");
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps remote manifests from opening local virtual files", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("#EXTM3U\n#EXTINF:1,\nfile:/private.mp4\n"));
  const run = context(["-show_streams", "https://media.example/input.m3u8"], fetch);
  const lookup = vi.spyOn(run.command.fs, "lookup");
  expect((await createFfprobeCommand().execute(run.command)).exitCode).toBe(1);
  expect(run.diagnostic()).toContain("requires HTTP(S) resources");
  expect(run.output()).toBe("");
  expect(lookup).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("keeps an explicitly selected remote concat manifest out of the virtual filesystem", async () => {
  const run = context(["-f", "concat", "-safe", "0", "-show_streams", "https://media.example/input.ffconcat"],
    async () => new Response("ffconcat version 1.0\nfile /private.wav\n"));
  const lookup = vi.spyOn(run.command.fs, "lookup");
  expect((await createFfprobeCommand().execute(run.command)).exitCode).toBe(1);
  expect(run.diagnostic()).toContain("Remote concat manifests are not supported");
  expect(lookup).not.toHaveBeenCalled();
});

it("stops waiting for a cancelled fetch and disposes its late response", async () => {
  const controller = new AbortController(), reason = new Error("stop fetch"), cancel = vi.fn();
  let respond!: (response: Response) => void;
  const run = context([], async () => new Promise<Response>(resolve => { respond = resolve; controller.abort(reason); }));
  const pending = createFfprobeCommand().execute({ ...run.command, ...createCommandArguments(["-show_streams", url]), signal: controller.signal });
  await expect(pending).rejects.toBe(reason);
  respond(new Response(new ReadableStream({ cancel })));
  await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
});

it("resolves a cross-origin HLS child and its root-relative resources on the child host", async () => {
  const parent = "https://media.example/master.m3u8", child = "https://cdn.example/sub/media.m3u8";
  const mp4 = createSyntheticMp4({ width: 32, height: 24, frameCount: 2, includeAudio: false });
  const fetch = vi.fn<typeof globalThis.fetch>(async target => {
    expect([parent, child, "https://cdn.example/clip.mp4"]).toContain(target);
    return new Response(target === parent ? `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100\n${child}\n`
      : target === child ? "#EXTM3U\n#EXTINF:1,\n/clip.mp4\n" : new Uint8Array(mp4));
  });
  const run = context(["-of", "json", "-show_entries", "stream=width,height", parent], fetch);
  expect((await createFfprobeCommand().execute(run.command)).exitCode, run.diagnostic()).toBe(0);
  expect(JSON.parse(run.output()).streams).toEqual([{ width: 32, height: 24 }]);
  expect(fetch.mock.calls.map(call => call[0])).toEqual([parent, child, "https://cdn.example/clip.mp4"]);
});

it("cancels a pending response-body read with the caller's reason", async () => {
  const controller = new AbortController(), reason = new Error("stop network probe");
  const cancel = vi.fn();
  const run = context([], async () => new Response(new ReadableStream({
    pull() { controller.abort(reason); }, cancel
  }, { highWaterMark: 0 })));
  const reader = createInputReader({ ...run.command, signal: controller.signal }, new MediaBudgetTracker());
  await expect(reader(url)).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("cancels a response when the parent input budget rejects its bytes", async () => {
  const cancel = vi.fn(), reason = new Error("parent input limit");
  const run = context([], async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(3)); }, cancel
  }, { highWaterMark: 0 })));
  const reader = createInputReader({ ...run.command, inputBudget: { maxBytes: 1, check() { throw reason; } } }, new MediaBudgetTracker());
  await expect(reader(url)).rejects.toBe(reason);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("declines synchronous URL evaluation before reading the filesystem", () => {
  const read = vi.fn(() => wav);
  expect(evalSyncFfprobe(undefined, ["-of", "json", url], read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});
