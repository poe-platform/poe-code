import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

async function run(args: string[], maxOutputBytes?: number) {
  const fs = createMemoryFuseFileSystem();
  const input = vi.fn(() => { throw new Error("Discovery must not read input"); });
  vi.spyOn(fs, "open").mockImplementation(input);
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand({ limits: maxOutputBytes === undefined ? {} : { maxOutputBytes } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() { yield input(); } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(input).not.toHaveBeenCalled();
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const prefix of [[], ["-hide_banner"]]) {
  it(`lists channel layouts without media (${prefix.join(" ")})`, async () => {
    const args = [...prefix, "-layouts"];
    const result = await run(args);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    // Recorded FFmpeg 5.1.4 channel descriptions and standard decompositions.
    expect(result.stdout).toContain("Individual channels:\nNAME           DESCRIPTION\nFL             front left\nFR             front right\nFC             front center\n");
    expect(result.stdout).toContain("\nStandard channel layouts:\nNAME           DECOMPOSITION\nmono           FC\nstereo         FL+FR\n");
    expect(result.stdout).toContain("5.1            FL+FR+FC+LFE+BL+BR\n");
    expect(result.stdout.length).toBeLessThan(8192);
    const read = vi.fn(() => { throw new Error("Discovery must not open a file"); });
    expect(evalSyncFfprobe(undefined, [...args, "/missing.wav"], read)).toBe(result.stdout);
    expect(read).not.toHaveBeenCalled();
  });
}

it("accounts for layout output before publishing", async () => {
  const report = await run(["-layouts"]);
  const bytes = new TextEncoder().encode(report.stdout).length;
  expect(bytes).toBeGreaterThan(0);
  expect(await run(["-layouts"], bytes)).toEqual(report);
  const limited = await run(["-layouts"], bytes - 1);
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("Resource limit exceeded for maxOutputBytes");
});

it("preserves format discovery and unknown-option rejection", async () => {
  const formats = await run(["-formats"]);
  expect(formats.exitCode).toBe(0);
  expect(formats.stderr).toBe("");
  expect(formats.stdout).toContain("File formats:\n");
  expect(await run(["-unknown_layouts"])).toEqual({ exitCode: 1, stdout: "", stderr: "ffprobe: Unknown option -unknown_layouts\n" });
});
