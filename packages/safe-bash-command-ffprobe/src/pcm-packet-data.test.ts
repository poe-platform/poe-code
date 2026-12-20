import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/pcm-packet-data.json" with { type: "json" };

// Recorded FFprobe 5.1.4 PCM16 payloads: mono/stereo, 17/319 frames.
async function probe(fixture: typeof fixtures[number], args = fixture.args, limits = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, fixture.args.at(-1)!, Buffer.from(fixture.inputHex, "hex"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { ...fixture.limits, ...limits } }).execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const fixture of fixtures) for (const forced of [false, true]) {
  it(`dumps PCM packet bytes after the header: ${fixture.name}, forced=${forced}`, async () => {
    const args = forced ? [...fixture.args.slice(0, 2), "-f", fixture.name.split("/")[0]!, ...fixture.args.slice(2)] : fixture.args;
    const result = await probe(fixture, args);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(fixture.expected);
  });
}

for (const format of ["ircam", "nistsphere"]) {
  const fixture = fixtures.find(row => row.name.startsWith(format))!;
  it(`exposes ${format} packet data through the synchronous API`, () => {
    const output = evalSyncFfprobe(undefined, fixture.args, () => Buffer.from(fixture.inputHex, "hex"));
    expect(output).toBeDefined();
    expect(JSON.parse(output!)).toEqual(fixture.expected);
  });

  it(`hashes only ${format} packet bytes`, async () => {
    const args = ["-v", "error", "-show_data_hash", "sha256", "-show_entries", "packet=pos,data_hash", "-of", "json", fixture.args.at(-1)!];
    const result = await probe(fixture, args);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ packets: [{ pos: "1024",
      data_hash: "SHA256:" + createHash("sha256").update(Buffer.from(fixture.inputHex, "hex").subarray(1024)).digest("hex")
    }] });
  });

  it(`does not render unselected ${format} packet data`, async () => {
    const args = fixture.args.map(arg => arg === "packet=pos,data" ? "packet=pos" : arg);
    const result = await probe(fixture, args, { maxOutputBytes: 128 });
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ packets: [{ pos: "1024" }] });
  });

  for (const limits of [{ maxInputBytes: 1024 }, { maxMemoryBytes: 1 }, { maxOutputBytes: 64 }]) {
    it(`bounds ${format} packet dumping by ${Object.keys(limits)[0]}`, async () => {
      const result = await probe(fixture, fixture.args, limits);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(Object.keys(limits)[0]);
      expect(result.stdout).toBe("");
    });
  }
}
