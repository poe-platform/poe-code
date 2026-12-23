import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { decodeImage } from "@poe-code/image-ast/portable";
import { expect, it, onTestFinished } from "vitest";
import { decodeApngSteps } from "./apng-input.js";
import { createMagickCommand, runMagickCli, runMagickCliSync } from "./index.js";
import fixture from "./fixtures/apng-gif-patches.json" with { type: "json" };

function visible(data: Uint8Array) {
  return Array.from(data, (value, index) => index % 4 !== 3 && data[index - index % 4 + 3] === 0 ? 0 : value);
}

for (const route of ["sync", "buffered", "retained"] as const) for (const plays of [1, 0, 4]) {
  it(`composes GIF patches into APNG display frames (${route}, plays=${plays})`, async () => {
    const original = Buffer.from(fixture.gif, "hex");
    const extension = Buffer.from("21ff0b4e45545343415045322e300301000000", "hex");
    extension.writeUInt16LE(plays === 0 ? 0 : plays - 1, 16);
    const input = plays === 1 ? original : Buffer.concat([original.subarray(0, 37), extension, original.subarray(37)]);
    const preserved = Buffer.from(input);
    const expected = visible(Buffer.from(fixture.rgba, "hex"));
    const files = new Map<string, Uint8Array>([["/in.gif", input]]);
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", input);
    const run = (args: string[]) => route === "sync" ? runMagickCliSync(args, files)
      : runMagickCli(args, route === "buffered" ? files : { filesystem: fs, cwd: "/" });
    const read = async (name: string) => route === "retained" ? readFuseFile(fs, name) : files.get(name)!;
    for (const options of [[], ["-coalesce"], ["-depth", "16"]]) {
      expect(await run(["/in.gif", ...options, "APNG:/middle.png"])).toMatchObject({ exitCode: 0, stderr: "" });
      const bytes = Buffer.from(await read("/middle.png"));
      let frames = 0;
      for (let offset = 8; offset < bytes.length; offset += bytes.readUInt32BE(offset) + 12) {
        const type = bytes.toString("ascii", offset + 4, offset + 8);
        if (type === "acTL") {
          expect(bytes.readUInt32BE(offset + 8)).toBe(4);
          expect(bytes.readUInt32BE(offset + 12)).toBe(plays);
        }
        if (type === "fcTL") {
          expect([bytes.readUInt32BE(offset + 12), bytes.readUInt32BE(offset + 16)]).toEqual([4, 3]);
          expect([bytes.readUInt32BE(offset + 20), bytes.readUInt32BE(offset + 24), bytes[offset + 32], bytes[offset + 33]]).toEqual([0, 0, 0, 0]);
          expect(bytes.readUInt16BE(offset + 28) / bytes.readUInt16BE(offset + 30)).toBe([0.07, 0.13, 0, 2.55][frames++]);
        }
      }
      expect(frames).toBe(4);
      const steps = decodeApngSteps(bytes);
      let result = steps.next();
      while (!result.done) result = steps.next();
      expect(result.value.flatMap(frame => visible(frame.data))).toEqual(expected);
      expect(await run(["APNG:/middle.png", "/out.gif"])).toMatchObject({ exitCode: 0, stderr: "" });
      const returned = decodeImage(await read("/out.gif"), { animated: true });
      expect(returned).toMatchObject({ width: 4, height: 12, pages: 4, delay: [70, 130, 0, 2550], loop: plays });
      expect(visible(returned.data)).toEqual(expected);
      expect(Buffer.from(await read("/in.gif"))).toEqual(preserved);
    }
  });
}

it("accounts APNG composition work and memory and unwinds refusal or cancellation", async () => {
  const input = Buffer.from(fixture.gif, "hex"), original = new TextEncoder().encode("existing output");
  async function run(stop?: { kind: "memory" | "work" | "cancel"; at: number }) {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.gif", input);
    await writeFuseFile(fs, "/out.png", original);
    const controller = new AbortController(), reason = new Error("composition budget stopped");
    let live = 0, peak = 0, reservations = 0, checkpoints = 0;
    const context: CommandContext = {
      command: "magick", args: createCommandArguments(["/in.gif", "APNG:/out.png"]).args,
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(),
      stdout: { async write() { throw new Error("unexpected stdout"); } },
      stderr: { async write() { throw new Error("unexpected stderr"); } },
      checkBudget() {
        checkpoints++;
        if (checkpoints === stop?.at && stop.kind !== "memory") {
          if (stop.kind === "work") throw reason;
          controller.abort(reason);
        }
      },
      memoryBudget: { reserve(bytes) {
        reservations++;
        if (reservations === stop?.at && stop.kind === "memory") throw reason;
        live += bytes;
        peak = Math.max(peak, live);
        expect(live).toBeLessThan(2 * 1024 * 1024);
        let released = false;
        return () => { expect(released).toBe(false); released = true; live -= bytes; };
      } },
    };
    const execution = createMagickCommand().execute(context);
    if (stop) {
      await expect(execution).rejects.toBe(reason);
      expect(await readFuseFile(fs, "/out.png")).toEqual(original);
    } else {
      expect(await execution).toEqual({ exitCode: 0 });
      expect(await readFuseFile(fs, "/out.png")).not.toEqual(original);
    }
    expect(live).toBe(0);
    expect(Buffer.from(await readFuseFile(fs, "/in.gif"))).toEqual(input);
    return { peak, reservations, checkpoints };
  }
  const baseline = await run();
  expect(baseline.peak).toBeGreaterThan(0);
  expect(baseline.checkpoints).toBeGreaterThan(20);
  for (const kind of ["memory", "work", "cancel"] as const) {
    const count = kind === "memory" ? baseline.reservations : baseline.checkpoints;
    await run({ kind, at: Math.floor(count / 2) });
  }
});
