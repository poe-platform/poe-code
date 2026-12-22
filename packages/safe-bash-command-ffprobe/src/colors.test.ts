import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createFfprobeCommand, evalSyncFfprobe, formatIntrospectionOutput } from "./media.js";

it("lists the recorded FFmpeg named RGB colors", () => {
  const output = formatIntrospectionOutput("-colors", []);
  const [heading, ...rows] = output.trim().toLowerCase().split("\n")
    .map(line => line.split(" ").filter(Boolean));
  expect(heading).toEqual(["name", "#rrggbb"]);
  expect(rows).toHaveLength(140);
  expect(new Set(rows.map(row => row[0])).size).toBe(140);
  // Compact samples recorded with FFmpeg 7.0.2; its spellings differ from CSS.
  expect(rows).toEqual(expect.arrayContaining([
    ["blue", "#0000ff"], ["red", "#ff0000"], ["lightgrey", "#d3d3d3"],
    ["green", "#008000"], ["lime", "#00ff00"], ["yellowgreen", "#9acd32"]
  ]));
  for (const row of rows) {
    expect(row).toHaveLength(2);
    expect(row[1]).toMatch(/^#[0-9a-f]{6}$/);
  }
  expect(formatIntrospectionOutput("-colors", [], "ffprobe")).toBe(output);
});

for (const maxOutputBytes of [8192, 1]) it(`lists colors without input within ${maxOutputBytes} output bytes`, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = vi.fn(() => { throw new Error("colors read input"); });
  vi.spyOn(fs, "open").mockImplementation(input);
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: { maxOutputBytes } }).execute({
      command: "ffprobe", args: ["-hide_banner", "-colors"], fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input(); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode, stderr).toBe(maxOutputBytes === 1 ? 1 : 0);
    if (maxOutputBytes === 1) {
      expect(stdout).toBe("");
      expect(stderr).toContain("maxOutputBytes");
    } else {
      expect(stdout).toBe(formatIntrospectionOutput("-colors", []));
      expect(stderr).toBe("");
      expect(evalSyncFfprobe(undefined, ["-hide_banner", "-colors"], input)).toBe(stdout);
    }
    expect(input).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { await fs.destroy(); }
});
