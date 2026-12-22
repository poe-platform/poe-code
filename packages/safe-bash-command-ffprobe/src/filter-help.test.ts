import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "./index.js";
import { evalSyncFfprobe, type MediaCommandsOptions } from "./media.js";
import reference from "./fixtures/filter-help.json" with { type: "json" };

async function run(args: string[], options: MediaCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createFfprobeCommand(options).execute({
      command: "ffprobe", args, fs, cwd: "/", env: {},
      signal: new AbortController().signal,
      stdin: (async function* () { throw new Error("help consumed stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

it("resolves each advertised reference filter to its own help", () => {
  const listing = evalSyncFfprobe(undefined, ["-filters"])!;
  const advertised = listing.split("\n").filter(line => line.startsWith("  "))
    .map(line => line.trimStart().split(" ", 1)[0]);
  for (const [name, digest] of Object.entries(reference.sha256)) {
    expect(advertised, name).toContain(name);
    const output = evalSyncFfprobe(undefined, ["-hide_banner", "-h", `filter=${name}`], () => {
      throw new Error("help read input");
    })!;
    expect(createHash("sha256").update(output).digest("hex"), name).toBe(digest);
  }
});

for (const [name, stdout] of Object.entries(reference.examples)) {
  it(`returns recorded ${name} help through the public command`, async () => {
    expect(await run(["-hide_banner", "-h", `filter=${name}`]))
      .toEqual({ exitCode: 0, stdout, stderr: "" });
  });
}

for (const flag of ["-h", "-?", "-help", "--help"]) {
  it(`preserves plain help and accepts the ${flag} filter target`, async () => {
    const plain = ["-hide_banner", flag];
    const stdout = "Multimedia stream analyzer (safe-bash pure-AST engine)\nusage: ffprobe [options] input_file\n";
    expect(evalSyncFfprobe(undefined, plain)).toBe(stdout);
    expect(await run(plain)).toEqual({ exitCode: 0, stdout, stderr: "" });
    const args = [...plain, "filter=volume"];
    expect(evalSyncFfprobe(undefined, args)).toBe(reference.examples.volume);
    expect(await run(args)).toEqual({ exitCode: 0, stdout: reference.examples.volume, stderr: "" });
    // Recorded FFprobe 7.0.2 diagnostic: successful stdout with no stderr.
    const unknown = [...plain, "filter=absent_filter"];
    const diagnostic = "Unknown filter 'absent_filter'.\n";
    expect(evalSyncFfprobe(undefined, unknown)).toBe(diagnostic);
    expect(await run(unknown)).toEqual({ exitCode: 0, stdout: diagnostic, stderr: "" });
  });
}

it("does not expose filters outside the portable inventory", async () => {
  for (const name of ["abuffer", "absent_filter", "", "VOLUME", "__proto__"]) {
    const args = ["-h", `filter=${name}`];
    const stdout = `Unknown filter '${name}'.\n`;
    expect(evalSyncFfprobe(undefined, args)).toBe(stdout);
    expect(await run(args)).toEqual({ exitCode: 0, stdout, stderr: "" });
  }
});

it.each([
  ["volume", reference.examples.volume],
  ["absent_filter", "Unknown filter 'absent_filter'.\n"],
  ["absent_滤", "Unknown filter 'absent_滤'.\n"]
])("enforces the %s filter help output limit before writing", async (name, stdout) => {
  const args = ["-hide_banner", "-h", `filter=${name}`];
  expect(evalSyncFfprobe(undefined, args)).toBe(stdout);
  const maxOutputBytes = new TextEncoder().encode(stdout).byteLength;
  expect(await run(args, { limits: { maxOutputBytes } })).toEqual({ exitCode: 0, stdout, stderr: "" });
  const limited = await run(args, { limits: { maxOutputBytes: maxOutputBytes - 1 } });
  expect(limited.exitCode).toBe(1);
  expect(limited.stdout).toBe("");
  expect(limited.stderr).toContain("maxOutputBytes");
});
