import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe } from "./media.js";

async function run(args: string[], maxOutputBytes?: number, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  const input = vi.fn(() => { throw new Error("Input must not be touched"); });
  vi.spyOn(fs, "open").mockImplementation(input);
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ asts: [], limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input(); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(input).not.toHaveBeenCalled();
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

it.each([[[]], [["/missing.wav"]], [["-"]]])("discovers sections without reading input %j", async input => {
  const result = await run(["-v", "error", "-sections", ...input]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe("");
  expect(result.stdout).toContain("Sections:\nW... = Section is a wrapper (contains other sections, no local entries)\n");
  expect(result.stdout).toContain(".A.. = Section contains an array of elements of the same type\n");
  expect(result.stdout).toContain("..V. = Section may contain a variable number of fields with variable keys\n");
  expect(result.stdout).toContain("...T = Section contain a unique type\nFLAGS NAME/UNIQUE_NAME\n----\nW...   root\n");
  expect(result.stdout).toContain(".A..      streams\n....          stream\n");
  expect(result.stdout).toContain(".A..      packets\n....          packet\n");
  expect(result.stdout).toContain("..V.              tags/stream_tags\n");
  expect(result.stdout).toContain("..VT                  side_data/stream_side_data\n");
  for (const name of ["frames", "format", "error"]) expect(result.stdout).toContain(`      ${name}\n`);
});

it("supports section discovery in synchronous evaluation", async () => {
  const read = vi.fn(() => { throw new Error("Input must not be touched"); });
  expect(evalSyncFfprobe(undefined, ["-sections", "/missing.wav"], read)).toBe((await run(["-sections"])).stdout);
  expect(read).not.toHaveBeenCalled();
});

it("still rejects unknown options", async () => {
  expect(await run(["-unknown_sections"])).toEqual({ exitCode: 1, stdout: "", stderr: "ffprobe: Unknown option -unknown_sections\n" });
});

it("admits the report against the exact output byte budget before publishing", async () => {
  const report = await run(["-sections"]);
  const bytes = new TextEncoder().encode(report.stdout).length;
  expect(bytes).toBeGreaterThan(0);
  expect(await run(["-sections"], bytes)).toEqual(report);
  const limited = await run(["-sections"], bytes - 1);
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});

it("honors cancellation before publishing section discovery", async () => {
  const error = new Error("stop section discovery");
  await expect(run(["-sections"], undefined, AbortSignal.abort(error))).rejects.toThrow(error);
});
