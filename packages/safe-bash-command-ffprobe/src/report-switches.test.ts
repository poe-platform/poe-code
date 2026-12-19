import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

async function run(args: string[], limits?: { maxOutputBytes: number }) {
  const fs = createMemoryFuseFileSystem();
  const bytes = new Uint8Array([128, 128, 128, 128, 128, 128]);
  await writeFuseFile(fs, "/input.raw", bytes);
  let stdout = "", stderr = "";
  const read = vi.fn(() => bytes);
  const stdin = vi.fn();
  try {
    const result = await createFfprobeCommand({ limits }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { stdin(); yield bytes; } },
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(stdin).not.toHaveBeenCalled();
    const sync = evalSyncFfprobe(undefined, args, read);
    if (result.exitCode === 0) expect(sync).toBe(stdout);
    return { ...result, stdout, stderr, read };
  } finally { await fs.destroy(); }
}

const input = ["-f", "rawvideo", "-video_size", "2x2", "/input.raw"];

it.each(["-show_program_version", "-show_library_versions", "-show_versions", "-show_pixel_formats"])("supports input-free structured report %s", async flag => {
  const result = await run([flag, "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  const report = JSON.parse(result.stdout);
  if (flag === "-show_program_version" || flag === "-show_versions") {
    expect(report.program_version.version).toBe("7.1-safe-bash");
    expect(report.program_version.compiler_ident).toBe("TypeScript");
  }
  // The portable AST runtime does not link native FFmpeg libraries.
  if (flag === "-show_library_versions" || flag === "-show_versions") expect(report.library_versions).toEqual([]);
  if (flag === "-show_pixel_formats") {
    expect(report.pixel_formats.map((row: { name: string }) => row.name)).toEqual(["yuv420p", "rgb24"]);
    expect(report.pixel_formats[0]).toEqual({ name: "yuv420p", nb_components: 3, log2_chroma_w: 1, log2_chroma_h: 1,
      bits_per_pixel: 12, flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 1, rgb: 0, alpha: 0 },
      components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }] });
  }
});

it.each([
  ["json", '"program_version":'], ["default", "[PROGRAM_VERSION]"], ["compact", "program_version|version="],
  ["csv", "program_version,7.1-safe-bash"], ["flat", 'program_version.version="7.1-safe-bash"'],
  ["ini", "[program_version]"], ["xml", '<program_version version="7.1-safe-bash"']
])("uses the %s writer and field selection for reports", async (writer, expected) => {
  const result = await run(["-show_entries", "program_version=version", "-of", writer!]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain(expected);
  expect(result.stdout).not.toContain("compiler_ident");
});

it("filters pixel descriptor fields and nested sections", async () => {
  const result = await run(["-show_entries", "pixel_format=name:pixel_format_flags=planar:pixel_format_component=bit_depth", "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ pixel_formats: [
    { name: "yuv420p", flags: { planar: 1 }, components: [{ bit_depth: 8 }, { bit_depth: 8 }, { bit_depth: 8 }] },
    { name: "rgb24", flags: { planar: 0 }, components: [{ bit_depth: 8 }, { bit_depth: 8 }, { bit_depth: 8 }] }
  ] });
});

it.each(["pixel_format_flags", "flags"])("omits explicitly deselected %s while preserving pixel descriptors", async section => {
  const result = await run(["-v", "error", "-show_pixel_formats", "-show_entries", `${section}=`, "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(JSON.parse(result.stdout)).toEqual({ pixel_formats: [
    { name: "yuv420p", nb_components: 3, log2_chroma_w: 1, log2_chroma_h: 1, bits_per_pixel: 12,
      components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }] },
    { name: "rgb24", nb_components: 3, bits_per_pixel: 24,
      components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }] }
  ] });
});

it.each(["flags", "pixel_format_flags"])("projects the %s section without reading input", async section => {
  for (const showPixelFormats of [false, true]) {
    for (const selectName of [false, true]) {
      const result = await run(["-v", "error", ...(showPixelFormats ? ["-show_pixel_formats"] : []),
        "-show_entries", `${selectName ? "pixel_format=name:" : ""}${section}=planar`, "-of", "json"]);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.read).not.toHaveBeenCalled();
      expect(JSON.parse(result.stdout)).toEqual({ pixel_formats: [
        { ...(showPixelFormats || selectName ? { name: "yuv420p" } : {}),
          ...(showPixelFormats && !selectName ? { nb_components: 3, log2_chroma_w: 1, log2_chroma_h: 1, bits_per_pixel: 12 } : {}),
          flags: { planar: 1 },
          ...(showPixelFormats ? { components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }] } : {}) },
        { ...(showPixelFormats || selectName ? { name: "rgb24" } : {}),
          ...(showPixelFormats && !selectName ? { nb_components: 3, bits_per_pixel: 24 } : {}),
          flags: { planar: 0 },
          ...(showPixelFormats ? { components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }] } : {}) }
      ] });
    }
  }
});

it.each(["-show_stream_groups", "-show_entries=stream_group"])("reports empty groups alongside existing streams: %s", async flag => {
  const result = await run([...(flag.includes("=") ? flag.split("=") : [flag]), "-show_streams", "-of", "json", ...input]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  const report = JSON.parse(result.stdout);
  expect(report.stream_groups).toEqual([]);
  expect(report.streams[0]).toMatchObject({ index: 0, codec_name: "rawvideo", pix_fmt: "yuv420p" });
});

it("accepts numeric log levels and attaches empty logs to frames without decoding", async () => {
  const result = await run(["-show_frames", "-show_log", "48", "-of", "json", ...input]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout).frames).toEqual([expect.objectContaining({ width: 2, height: 2, logs: [] })]);
  const disabled = await run(["-show_frames", "-show_log", "0", "-of", "json", ...input]);
  expect(JSON.parse(disabled.stdout).frames[0]).not.toHaveProperty("logs");
  const alone = await run(["-show_log", "48", "-of", "json", ...input]);
  expect(JSON.parse(alone.stdout)).toEqual({});
});

it.each(["debug", "1.5", "2147483648", ""])("rejects invalid log level %j", async level => {
  const result = await run(["-show_log", level, ...input]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("-show_log requires an integer");
});

it("keeps media reports input-dependent and validates report writers", async () => {
  for (const args of [["-show_stream_groups"], ["-show_log", "48"], ["-show_program_version", "-of", "invalid"]]) {
    const result = await run(args);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("Unknown option");
  }
});

it.each([["-show_pixel_formats"], ["-show_entries", "flags=planar"], ["-show_entries", "pixel_format_flags=planar"]])("applies output limits to input-free reports: %j", async (...args) => {
  const result = await run([...args, "-of", "json"], { maxOutputBytes: 16 });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});


it.each([
  ["default", "FLAGS:big_endian=0", "[COMPONENT]\nindex=1\nbit_depth=8"],
  ["compact", "flags:planar=1", "index=1|bit_depth=8"],
  ["csv", "pixel_format,yuv420p,3,1,1,12", ",component,1,8\ncomponent,2,8\ncomponent,3,8\n"],
  ["flat", "pixel_formats.pixel_format.0.flags.planar=1", "pixel_formats.pixel_format.0.components.component.0.bit_depth=8"],
  ["ini", "[pixel_formats.pixel_format.0.flags]", "[pixel_formats.pixel_format.0.components.component.0]"],
  ["xml", '<flags big_endian="0"', '<component index="1" bit_depth="8"/>']
])("preserves pixel descriptor children in %s", async (writer, flags, component) => {
  const result = await run(["-show_pixel_formats", "-of", writer!]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain(flags);
  expect(result.stdout).toContain(component);
});

it("combines build identity and metadata without bypassing input errors", async () => {
  const result = await run(["-show_versions", "-show_format", "-of", "json", ...input]);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ program_version: { version: "7.1-safe-bash" }, library_versions: [], format: { format_name: "rawvideo" } });
  const missing = await run(["-show_versions", "/missing.wav"]);
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr).not.toBe("");
  expect(missing.stdout).toBe("");
});

// Recorded FFmpeg n7.1 projections for the two portable pixel formats.
it.each([
  ["components", [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }]],
  ["pixel_format_components", [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }]],
  ["component", [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }]],
  ["component=bit_depth", [{ bit_depth: 8 }, { bit_depth: 8 }, { bit_depth: 8 }]],
  ["pixel_format_component=bit_depth", [{ bit_depth: 8 }, { bit_depth: 8 }, { bit_depth: 8 }]]
] as const)("selects standalone pixel components with %s", async (selection, components) => {
  const result = await run(["-v", "error", "-show_entries", selection, "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(JSON.parse(result.stdout).pixel_formats).toEqual([{ components }, { components }]);
});

it.each([
  ["components", [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }]],
  ["component=index", [{ index: 1 }, { index: 2 }, { index: 3 }]],
  ["component=", undefined],
  ["components=", undefined]
] as const)("selects nested pixel components with %s", async (selection, components) => {
  const result = await run(["-show_entries", `pixel_format=name:${selection}`, "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(JSON.parse(result.stdout).pixel_formats).toEqual([
    { name: "yuv420p", ...(components ? { components } : {}) },
    { name: "rgb24", ...(components ? { components } : {}) }
  ]);
});

it("keeps explicitly enabled pixel children while selecting empty component fields", async () => {
  const result = await run(["-show_pixel_formats", "-show_entries", "pixel_format=name:component=", "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(JSON.parse(result.stdout).pixel_formats).toEqual([
    { name: "yuv420p", flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 1, rgb: 0, alpha: 0 }, components: [{}, {}, {}] },
    { name: "rgb24", flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 0, rgb: 1, alpha: 0 }, components: [{}, {}, {}] }
  ]);
});

it("applies output limits to standalone component reports", async () => {
  const result = await run(["-show_entries", "components", "-of", "json"], { maxOutputBytes: 16 });
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});

it("selects component fields throughout an explicitly enabled pixel report", async () => {
  const result = await run(["-show_pixel_formats", "-show_entries", "component=bit_depth", "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(JSON.parse(result.stdout).pixel_formats).toEqual([
    { name: "yuv420p", nb_components: 3, log2_chroma_w: 1, log2_chroma_h: 1, bits_per_pixel: 12,
      flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 1, rgb: 0, alpha: 0 },
      components: [{ bit_depth: 8 }, { bit_depth: 8 }, { bit_depth: 8 }] },
    { name: "rgb24", nb_components: 3, bits_per_pixel: 24,
      flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 0, rgb: 1, alpha: 0 },
      components: [{ bit_depth: 8 }, { bit_depth: 8 }, { bit_depth: 8 }] }
  ]);
});

it.each([false, true])("retains explicitly enabled pixel children when filtering parent fields: %s", async showPixelFormats => {
  const result = await run(["-v", "error", ...(showPixelFormats ? ["-show_pixel_formats"] : []),
    "-show_entries", "pixel_format=name", "-of", "json"]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(JSON.parse(result.stdout)).toEqual({ pixel_formats: [
    { name: "yuv420p", ...(showPixelFormats ? {
      flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 1, rgb: 0, alpha: 0 },
      components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }]
    } : {}) },
    { name: "rgb24", ...(showPixelFormats ? {
      flags: { big_endian: 0, palette: 0, bitstream: 0, hwaccel: 0, planar: 0, rgb: 1, alpha: 0 },
      components: [{ index: 1, bit_depth: 8 }, { index: 2, bit_depth: 8 }, { index: 3, bit_depth: 8 }]
    } : {}) }
  ] });
});

// Recorded first yuv420p descriptor from @ffmpeg/core 0.12.10.
it.each([
  ["default", `[PIXEL_FORMAT]
name=yuv420p
nb_components=3
log2_chroma_w=1
log2_chroma_h=1
bits_per_pixel=12
FLAGS:big_endian=0
FLAGS:palette=0
FLAGS:bitstream=0
FLAGS:hwaccel=0
FLAGS:planar=1
FLAGS:rgb=0
FLAGS:alpha=0
[COMPONENT]
index=1
bit_depth=8
[/COMPONENT]
[COMPONENT]
index=2
bit_depth=8
[/COMPONENT]
[COMPONENT]
index=3
bit_depth=8
[/COMPONENT]
[/PIXEL_FORMAT]`],
  ["default=nw=1", `name=yuv420p
nb_components=3
log2_chroma_w=1
log2_chroma_h=1
bits_per_pixel=12
FLAGS:big_endian=0
FLAGS:palette=0
FLAGS:bitstream=0
FLAGS:hwaccel=0
FLAGS:planar=1
FLAGS:rgb=0
FLAGS:alpha=0
index=1
bit_depth=8
index=2
bit_depth=8
index=3
bit_depth=8`],
  ["default=nk=1", `[PIXEL_FORMAT]
yuv420p
3
1
1
12
0
0
0
0
1
0
0
[COMPONENT]
1
8
[/COMPONENT]
[COMPONENT]
2
8
[/COMPONENT]
[COMPONENT]
3
8
[/COMPONENT]
[/PIXEL_FORMAT]`],
])("matches default pixel descriptor output for %s", async (writer, expected) => {
  const args = ["-v", "error", "-show_pixel_formats", "-of", writer!];
  const result = await run(args);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(result.stdout.split("\n").slice(0, expected!.split("\n").length).join("\n")).toBe(expected);
  const limited = await run(args, { maxOutputBytes: 16 });
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});

// Recorded first yuv420p descriptor from @ffmpeg/core 0.12.10.
it.each([
  ["compact", "pixel_format|name=yuv420p|nb_components=3|log2_chroma_w=1|log2_chroma_h=1|bits_per_pixel=12|flags:big_endian=0|flags:palette=0|flags:bitstream=0|flags:hwaccel=0|flags:planar=1|flags:rgb=0|flags:alpha=0|component|index=1|bit_depth=8\ncomponent|index=2|bit_depth=8\ncomponent|index=3|bit_depth=8\n"],
  ["compact=p=0", "name=yuv420p|nb_components=3|log2_chroma_w=1|log2_chroma_h=1|bits_per_pixel=12|flags:big_endian=0|flags:palette=0|flags:bitstream=0|flags:hwaccel=0|flags:planar=1|flags:rgb=0|flags:alpha=0|index=1|bit_depth=8\nindex=2|bit_depth=8\nindex=3|bit_depth=8\n"],
  ["compact=nk=1", "pixel_format|yuv420p|3|1|1|12|0|0|0|0|1|0|0|component|1|8\ncomponent|2|8\ncomponent|3|8\n"],
  ["compact=s=~", "pixel_format~name=yuv420p~nb_components=3~log2_chroma_w=1~log2_chroma_h=1~bits_per_pixel=12~flags:big_endian=0~flags:palette=0~flags:bitstream=0~flags:hwaccel=0~flags:planar=1~flags:rgb=0~flags:alpha=0~component~index=1~bit_depth=8\ncomponent~index=2~bit_depth=8\ncomponent~index=3~bit_depth=8\n"],
  ["csv", "pixel_format,yuv420p,3,1,1,12,0,0,0,0,1,0,0,component,1,8\ncomponent,2,8\ncomponent,3,8\n"],
  ["csv=p=0", "yuv420p,3,1,1,12,0,0,0,0,1,0,0,1,8\n2,8\n3,8\n"],
  ["csv=nk=0", "pixel_format,name=yuv420p,nb_components=3,log2_chroma_w=1,log2_chroma_h=1,bits_per_pixel=12,flags:big_endian=0,flags:palette=0,flags:bitstream=0,flags:hwaccel=0,flags:planar=1,flags:rgb=0,flags:alpha=0,component,index=1,bit_depth=8\ncomponent,index=2,bit_depth=8\ncomponent,index=3,bit_depth=8\n"],
])("preserves compact pixel component records for %s", async (writer, expected) => {
  const args = ["-v", "error", "-show_pixel_formats", "-of", writer!];
  const result = await run(args);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.read).not.toHaveBeenCalled();
  expect(result.stdout.split("\n").slice(0, 3).join("\n") + "\n").toBe(expected);
  expect(result.stdout.split("\n")).toHaveLength(7);
  // Reject the whole staged report even when the limit falls between component records.
  const limited = await run(args, { maxOutputBytes: expected!.indexOf("\n") + 1 });
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});
