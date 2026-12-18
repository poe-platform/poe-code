import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { parseArguments } from "./probe.js";

const bytes = new TextEncoder().encode(";FFMETADATA1\nfoo:bar=Colon\nfoo,bar=Comma\ntitle=Control\nignored=Hidden\n");

it.each([
  ["format_tags=foo\\:bar", { "foo:bar": "Colon" }],
  ["format_tags='foo:bar'", { "foo:bar": "Colon" }],
  ["format_tags=foo\\,bar", { "foo,bar": "Comma" }],
  ["format_tags='foo,bar'", { "foo,bar": "Comma" }],
  [" 'format_tags' = title ", { title: "Control" }],
  ["format_tags='foo:bar',foo\\,bar:format_tags=title", { "foo:bar": "Colon", "foo,bar": "Comma", title: "Control" }],
  ["format_tags=:format_tags=foo\\:bar:format=", { "foo:bar": "Colon" }],
  ["format_tags=foo\\,bar:format_tags=:stream=", { "foo,bar": "Comma" }],
  ["format_tags=", undefined]
] as const)("selects literal metadata fields with %s", async (entries, tags) => {
  const args = ["-v", "error", "-show_entries", entries, "-of", "json", "/input.ffmeta"];
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.ffmeta", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const expected = tags ? { format: { tags } } : {};
  expect(JSON.parse(stdout)).toEqual(expected);
  expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
  expect(parseArguments(args).sections.get("format_tags")).toEqual(tags ? Object.keys(tags) : []);
});

it.each(["format_tags=foo\\:bar", "format_tags='foo:bar"])("unions repeated options after %s without exposing unselected metadata", entries => {
  const args = ["-show_entries", entries, "-show_entries", "format_tags='foo,bar'", "-of", "json", "-"];
  expect(JSON.parse(evalSyncFfprobe(bytes, args)!)).toEqual({ format: { tags: { "foo:bar": "Colon", "foo,bar": "Comma" } } });
  expect(parseArguments(args).sections.get("format_tags")).toEqual(["foo:bar", "foo,bar"]);
});

it("rejects a quoted unknown section before reading the source", () => {
  const read = vi.fn(() => bytes);
  expect(evalSyncFfprobe(undefined, ["-show_entries", "'format:tags'=title", "/input.ffmeta"], read)).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});
