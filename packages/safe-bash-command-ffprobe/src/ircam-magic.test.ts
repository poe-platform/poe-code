import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import cases from "./fixtures/ircam-magic.json" with { type: "json" };

// Recorded FFprobe 5.1.4 values, with FFmpeg 7.1's empty stream_groups field.
for (const fixture of cases) for (const filename of ["/in.sf", "/in.bin"]) {
  it(`recognizes IRCAM byte orders: ${fixture.name}, ${filename}`, async () => {
    const bytes = Buffer.alloc(fixture.inputBytes);
    bytes.set(Buffer.from(fixture.headerHex, "hex"));
    const args = [...fixture.args.slice(0, -1), filename];
    const explicit = args.includes("-f");
    const rejected = fixture.headerHex.startsWith("0004a364") && filename.endsWith(".bin") && !explicit;
    const base = createMemoryFuseFileSystem();
    await writeFuseFile(base, filename, bytes);
    const reads: number[][] = [];
    const fs = new Proxy(base, { get(target, key) {
      if (key === "read") return async (...args: Parameters<typeof base.read>) => {
        const chunk = await target.read(...args);
        reads.push([Number(args[2]), chunk.length]);
        return chunk;
      };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    let output = "", diagnostic = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, diagnostic).toBe(rejected ? 1 : 0);
    if (rejected) {
      expect(diagnostic).toContain("Invalid data found");
      return;
    }
    expect(diagnostic).toBe("");
    expect(JSON.parse(output)).toEqual(fixture.expected);
    expect(reads).toEqual(explicit ? [[0, 16]] : [[0, 12], [0, 16]]);
  });
}

it("recognizes additional IRCAM signatures through the synchronous API", () => {
  const fixture = cases[0]!;
  const bytes = Buffer.alloc(fixture.inputBytes);
  bytes.set(Buffer.from(fixture.headerHex, "hex"));
  expect(JSON.parse(evalSyncFfprobe(undefined, fixture.args, () => bytes)!)).toEqual(fixture.expected);
});
