import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import type { CommandContext } from "safe-bash-contracts/command";
import { FsError } from "safe-bash-contracts/errors";
import { expect, onTestFinished, test, vi } from "vitest";
import { createConvertCommand } from "./index.js";

function ppm(size: number) {
  const header = new TextEncoder().encode(`P6\n${size} ${size}\n255\n`);
  const pixels = Uint8Array.from({ length: size * size * 3 }, (_, i) => (37 * i + Math.floor(i / 11)) % 256);
  const input = new Uint8Array(header.length + pixels.length), expected = new Uint8Array(input.length);
  input.set(header);
  input.set(pixels, header.length);
  expected.set(header);
  for (let y = 0; y < size; y++) expected.set(pixels.subarray(y * size * 3, (y + 1) * size * 3), header.length + (size - y - 1) * size * 3);
  return { input, expected, args: ["/in.ppm", "-flip", "-depth", "8", "/out.ppm"], output: "/out.ppm" };
}

function fits(width: number, height: number) {
  const cards = ["SIMPLE  =                    T", "BITPIX  =                    8", "NAXIS   =                    2", `NAXIS1  = ${String(width).padStart(20)}`, `NAXIS2  = ${String(height).padStart(20)}`, "END"];
  const input = new Uint8Array(2880 + Math.ceil(width * height / 2880) * 2880), expected = new Uint8Array(width * height * 2);
  input.set(new TextEncoder().encode(cards.map(card => card.padEnd(80)).join("").padEnd(2880)));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x, value = (37 * i + Math.floor(i / 11)) % 256;
    input[2880 + i] = value;
    const offset = ((height - y - 1) * width + x) * 2;
    expected[offset] = expected[offset + 1] = value;
  }
  return { input, expected, args: ["/in.fits", "-depth", "16", "-endian", "MSB", "gray:/out.raw"], output: "/out.raw" };
}

async function invocation(fixture: ReturnType<typeof ppm>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, fixture.args[0]!, fixture.input);
  const stdout = vi.fn(async (_bytes: Uint8Array) => {}), stderr = vi.fn(async (_bytes: Uint8Array) => {});
  const context: CommandContext = {
    command: "convert", args: createCommandArguments(fixture.args).args, cwd: "/", env: {}, fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { write: stdout }, stderr: { write: stderr },
  };
  return { context, stdout, stderr };
}

for (const [name, fixture] of [["64x64 PPM flip", ppm(64)], ["256x256 PPM flip", ppm(256)], ["384-pixel FITS", fits(24, 16)], ["98,304-pixel FITS", fits(384, 256)]] as const) {
  test(`direct convert checks its owner throughout ${name} and preserves exact pixels`, async () => {
    const run = await invocation(fixture), checkBudget = vi.fn(), inputCheck = vi.fn();
    let beforePublication = 0;
    const publish = run.context.fs.publish!.bind(run.context.fs);
    vi.spyOn(run.context.fs, "publish").mockImplementation((...args) => {
      beforePublication = checkBudget.mock.calls.length;
      return publish(...args);
    });
    expect(await createConvertCommand().execute({ ...run.context, checkBudget, inputBudget: { maxBytes: fixture.input.length, check: inputCheck } })).toEqual({ exitCode: 0 });
    expect(await readFuseFile(run.context.fs, fixture.output)).toEqual(fixture.expected);
    expect(beforePublication).toBeGreaterThan(20);
    expect(checkBudget.mock.calls.length).toBeGreaterThan(beforePublication);
    expect(inputCheck).toHaveBeenCalled();
    const charged = inputCheck.mock.calls.at(-1)![0];
    expect(charged).toBeGreaterThan(0);
    expect(charged).toBeLessThanOrEqual(fixture.input.length);
    expect(run.stdout).not.toHaveBeenCalled();
    expect(run.stderr).not.toHaveBeenCalled();

    for (const refusal of [1, Math.floor(beforePublication / 2), beforePublication, checkBudget.mock.calls.length]) {
      const rejected = await invocation(fixture);
      const reason = new FsError("ENOENT", { message: "execution owner refused conversion" });
      let checks = 0;
      await expect(createConvertCommand().execute({ ...rejected.context, checkBudget() {
        if (++checks === refusal) throw reason;
      } })).rejects.toBe(reason);
      expect(checks).toBe(refusal);
      await expect(readFuseFile(rejected.context.fs, fixture.output)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readFuseFile(rejected.context.fs, fixture.args[0]!)).toEqual(fixture.input);
      expect(rejected.stdout).not.toHaveBeenCalled();
      expect(rejected.stderr).not.toHaveBeenCalled();
    }

    const unrestricted = await invocation(fixture), unrestrictedInputCheck = vi.fn();
    expect(await createConvertCommand().execute({ ...unrestricted.context, inputBudget: { maxBytes: fixture.input.length, check: unrestrictedInputCheck } })).toEqual({ exitCode: 0 });
    expect(unrestrictedInputCheck.mock.calls).toEqual(inputCheck.mock.calls);
    expect(await readFuseFile(unrestricted.context.fs, fixture.output)).toEqual(fixture.expected);
  });
}

test("direct convert still enforces its local input allowance with accepting owners", async () => {
  const fixture = ppm(64), run = await invocation(fixture), checkBudget = vi.fn();
  let live = 0;
  await expect(createConvertCommand({ limits: { maxInputBytes: Math.floor(fixture.input.length / 2) } }).execute({ ...run.context, checkBudget,
    memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
  })).rejects.toThrow("input byte limit");
  expect(live).toBe(0);
  expect(checkBudget).toHaveBeenCalled();
  await expect(readFuseFile(run.context.fs, fixture.output)).rejects.toMatchObject({ code: "ENOENT" });
  expect(run.stdout).not.toHaveBeenCalled();
  expect(run.stderr).not.toHaveBeenCalled();
});

for (const [name, fixture, prefix] of [
  ["PPM flip", ppm(64), []],
  ["unsigned FITS", fits(24, 16), []],
  ["single benchmark", ppm(64), ["-bench", "1"]],
  ["repeated benchmark", ppm(64), ["-bench", "3"]],
] as const) {
  test(`direct convert balances caller memory for ${name}`, async () => {
    const run = await invocation(fixture), inputCheck = vi.fn();
    const args = createCommandArguments([...prefix, ...fixture.args]).args;
    const iterations = prefix[1] === "3" ? 3 : 1;
    let live = 0, peak = 0, reservations = 0;
    const memoryBudget = { reserve(bytes: number) {
      expect(bytes).toBeGreaterThan(0);
      if (live + bytes > 8 * 1024 * 1024) throw new Error("finite memory allowance exceeded");
      live += bytes;
      peak = Math.max(peak, live);
      reservations++;
      let released = false;
      return () => { expect(released).toBe(false); released = true; live -= bytes; };
    } };
    expect(await createConvertCommand().execute({ ...run.context, args, memoryBudget,
      inputBudget: { maxBytes: fixture.input.length * iterations, check: inputCheck },
    })).toEqual({ exitCode: 0 });
    expect(peak).toBeGreaterThan(0);
    expect(live).toBe(0);
    expect(await readFuseFile(run.context.fs, fixture.output)).toEqual(fixture.expected);

    const control = await invocation(fixture), controlInputCheck = vi.fn();
    expect(await createConvertCommand().execute({ ...control.context,
      args,
      inputBudget: { maxBytes: fixture.input.length * iterations, check: controlInputCheck },
    })).toEqual({ exitCode: 0 });
    expect(inputCheck.mock.calls).toEqual(controlInputCheck.mock.calls);
    expect(await readFuseFile(control.context.fs, fixture.output)).toEqual(fixture.expected);

    for (const outcome of ["refusal", "cancellation"] as const) {
      for (const stop of new Set([1, Math.ceil(reservations / 2), reservations])) {
        const rejected = await invocation(fixture), controller = new AbortController();
        const reason = new Error(outcome);
        let calls = 0, retained = 0;
        await expect(createConvertCommand().execute({ ...rejected.context,
          args, signal: controller.signal,
          memoryBudget: { reserve(bytes) {
            if (++calls === stop) {
              if (outcome === "refusal") throw reason;
              controller.abort(reason);
            }
            retained += bytes;
            return () => { retained -= bytes; };
          } },
        })).rejects.toBe(reason);
        expect(calls).toBeGreaterThanOrEqual(stop);
        expect(retained).toBe(0);
        // Later benchmark iterations can leave the completed earlier result.
        if (prefix[1] === "3" && stop > reservations / 3) {
          expect(await readFuseFile(rejected.context.fs, fixture.output)).toEqual(fixture.expected);
        } else {
          await expect(readFuseFile(rejected.context.fs, fixture.output)).rejects.toMatchObject({ code: "ENOENT" });
        }
        expect(await readFuseFile(rejected.context.fs, fixture.args[0]!)).toEqual(fixture.input);
        expect(rejected.stdout).not.toHaveBeenCalled();
        expect(rejected.stderr).not.toHaveBeenCalled();
      }
    }
  });
}
