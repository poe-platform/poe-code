import { expect, test, vi } from "vitest";
import { Shell } from "@poe-platform/safe-bash/shell";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "@poe-platform/safe-bash/contracts";
import { registerYieldCheckpoint } from "@poe-platform/safe-bash/contracts/yield";
import { CircuitSimulation, parseCircuit, createFalstadCommand, falstadCommands, type FalstadCommandsOptions } from "./index.js";
import motorRotation from "./dc-motor-rotation.native.json" with { type: "json" };
import threePhase from "./three-phase-common-mode.native.json" with { type: "json" };

const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 100 0 0 1000\nr 100 0 100 80 0 1000\ng 100 80 100 96 0";
const adaptive = `<cir f="65" ts="2e-6" mts="6e-7">
  <R x="240 240 160 240" maxv="0.65"/>
  <r x="240 240 320 240" r="490000"/>
  <VCCS x="320 240 416 240" ic="1" ex="0"/>
  <w x="416 240 320 240"/>
  <g x="416 272 480 272"/>
</cir>`;

async function run(input = source, args: string[] = [], options: FalstadCommandsOptions = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.falstad", new TextEncoder().encode(input));
  let stdout = "", stderr = "";
  const result = await createFalstadCommand(options).execute({ command: "falstad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr, fs };
}

test("renders stdin to SVG and virtual input files to JSON measurements", async () => {
  expect(await run()).toMatchObject({ exitCode: 0, stderr: "", stdout: expect.stringContaining("<svg") });
  const result = await run(source, ["input.falstad", "--format", "json", "-o", "state.json"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
  const data = JSON.parse(new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")));
  expect(data.elements[1].current).toBeCloseTo(0.0025, 9);
});

test.each(["stdin", "file", "output file"])("completes adaptive and fixed durations through %s", async route => {
  expect(new CircuitSimulation(parseCircuit(adaptive)).step().time).toBe(1e-6);
  for (const input of [adaptive, adaptive.replace('f="65"', 'f="1"')]) {
    for (const time of [0, 1e-22, 0.5e-6, 2e-6, 2.5e-6, 16e-6, 64e-6, 64e-6 + Number.EPSILON * 64e-6]) {
      const simulation = new CircuitSimulation(parseCircuit(input));
      const expected = time === 0 ? simulation.step() : simulation.advance(time);
      const args = ["--format", "json", "--time", String(time)];
      if (route !== "stdin") args.unshift("input.falstad");
      if (route === "output file") args.push("-o", "state.json");
      const result = await run(input, args);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      const json = route === "output file"
        ? new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")) : result.stdout;
      if (route === "output file") expect(result.stdout).toBe("");
      const state = JSON.parse(json);
      if (time > 0) expect(Math.abs(state.time - time)).toBeLessThanOrEqual(Number.EPSILON * time * 4);
      expect(state).toEqual({ ...expected, time: expect.closeTo(expected.time, 18), elements: expected.elements.map(element => ({
        ...element, voltage: expect.closeTo(element.voltage, 12), current: expect.closeTo(element.current, 15),
        voltages: element.voltages.map(value => expect.closeTo(value, 12)),
        currents: element.currents.map(value => expect.closeTo(value, 15)), charge: expect.closeTo(element.charge, 24)
      })) });
      expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.falstad"))).toBe(input);
    }
  }
});

test("charges the extra adaptive steps to the step budget", async () => {
  const args = ["--format", "json", "--time", "2e-6"];
  expect(await run(adaptive, args, { limits: { maxSteps: 1 } })).toMatchObject({
    exitCode: 1, stdout: "", stderr: expect.stringContaining("step limit")
  });
  const result = await run(adaptive, args, { limits: { maxSteps: 2 } });
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  expect(JSON.parse(result.stdout).time).toBe(2e-6);
});

test("yields and preserves cancellation during the extra adaptive steps", async () => {
  const controller = new AbortController(), reason = { stop: "adaptive simulation" };
  const step = vi.spyOn(CircuitSimulation.prototype, "step");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 3) controller.abort(reason); });
  try {
    await expect(run(adaptive, ["--time", "126e-6", "--format", "json"], {}, controller.signal)).rejects.toBe(reason);
    expect(step).toHaveBeenCalledTimes(64);
    expect(checkpoints).toBe(3);
  } finally { step.mockRestore(); }
});

test.each(["stdin", "file", "output file"])("preserves native three-phase common-mode currents through %s", async route => {
  for (const row of threePhase.cases) {
    const frame = row.frames.at(-1)!;
    const args = ["--format", "json", "--time", String(frame.step * row.dt)];
    if (route !== "stdin") args.unshift("input.falstad");
    if (route === "output file") args.push("-o", "state.json");
    const result = await run(row.source, args);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const json = route === "output file"
      ? new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")) : result.stdout;
    if (route === "output file") expect(result.stdout).toBe("");
    const state = JSON.parse(json), motor = state.elements[0];
    const simulation = new CircuitSimulation(parseCircuit(row.source));
    for (let step = 0; step < frame.step; step++) simulation.step(row.dt);
    expect(json).toBe(JSON.stringify(simulation.snapshot()) + "\n");
    expect(motor.angularVelocity).toBeCloseTo(-frame.speed, 9);
    expect(motor.rotorAngle).toBeCloseTo(row.initialAngle - frame.angle, 9);
    for (const [winding, current] of frame.currents.entries()) {
      expect(motor.currents[2 * winding]).toBeCloseTo(current, 9);
    }
  }
});

test.each(motorRotation.cases)("renders native DC motor rotation through CLI SVG: $name", async entry => {
  for (const frame of entry.frames) {
    const result = await run(entry.source, ["input.falstad", "--format", "svg", "--time", String(frame.step * .001)]);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    // Recorded native displacement, normalized to the product's rotation sign.
    const rotation = (entry.initialAngle - frame.angle) * entry.gearRatio;
    const degrees = Number(result.stdout.match(/data-motor-rotor="true" transform="rotate\(([-\d.]+)/)?.[1]);
    expect(degrees).toBeCloseTo(rotation * 180 / Math.PI, 3);
  }
});

test.each(["stdin", "file", "output file"])("imports escaped custom logic names through %s", async route => {
  const input = String.raw`! two\swords 0 A Q probe A\qA
208 320 240 352 240 0 two\swords 0`;
  const args = ["--format", "json", "--time", ".00001"];
  if (route !== "stdin") args.unshift("input.falstad");
  if (route === "output file") args.push("-o", "state.json");
  const result = await run(input, args);
  expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  const json = route === "output file"
    ? new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")) : result.stdout;
  if (route === "output file") expect(result.stdout).toBe("");
  expect(JSON.parse(json)).toMatchObject({ time: .00001, elements: [{ voltages: [0, 0] }] });
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.falstad"))).toBe(input);
});

test.each(["stdin", "file", "output file"])("resets incompatible series inductor histories through %s", async route => {
  // Recorded CircuitJS1 currents at the first and eighth intervals, for both integrators.
  for (const [flags, currents] of [[0, [.00003332777870355, .000499372754283981]],
    [2, [.000066644451849384, .000532534221408059]]] as const) {
    for (const input of [
      `<cir ts=".00001"><r x="0 0 80 0" r="10"/>
<l x="80 0 80 80" f="${flags}" l=".1" i=".1" ic="0"/>
<l x="80 80 80 160" f="${flags}" l=".2" i=".2" ic="0"/>
<g x="80 160 80 192"/><R x="0 0 -48 0" maxv="2"/></cir>`,
      `$ 1 .00001 10 50 5 50
r 0 0 80 0 0 10
l 80 0 80 80 ${flags} .1 .1 0
l 80 80 80 160 ${flags} .2 .2 0
g 80 160 80 192 0
R 0 0 -48 0 0 0 40 2 0`
    ]) {
      for (const [index, time] of [.00001, .00008].entries()) {
        const args = ["--format", "json", "--time", String(time)];
        if (route !== "stdin") args.unshift("input.falstad");
        if (route === "output file") args.push("-o", "state.json");
        const result = await run(input, args);
        expect(result).toMatchObject({ exitCode: 0, stderr: "" });
        const json = route === "output file"
          ? new TextDecoder().decode(await readFuseFile(result.fs, "/state.json")) : result.stdout;
        if (route === "output file") expect(result.stdout).toBe("");
        const state = JSON.parse(json);
        expect(state.time).toBeCloseTo(time, 14);
        for (const coil of [1, 2]) expect(state.elements[coil].current).toBeCloseTo(currents[index]!, 12);
        expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.falstad"))).toBe(input);
      }
    }
  }
});

test.each([["--unknown"], ["--time"], ["--format", "exe"], ["--time", "NaN"], ["--theme", "pink"], ["one", "two"]])("rejects malformed arguments %j", async (...args) => {
  expect(await run(source, args)).toMatchObject({ exitCode: 1, stdout: "" });
});

test("malformed circuits and exhausted simulation budgets produce no output", async () => {
  expect(await run("999 0 0 100 0 0")).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("unsupported element") });
  expect(await run(source, ["--time", "1"], { limits: { maxSteps: 2 } })).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("step limit") });
  expect(await run(source, [], { limits: { maxOutputBytes: 5 } })).toMatchObject({ exitCode: 1, stdout: "" });
});

test("honors input bounds and preserves cancellation", async () => {
  await expect(run(source, [], { limits: { maxInputBytes: 4 } })).rejects.toThrow("input byte limit");
  const controller = new AbortController(), reason = new Error("stop simulation"); controller.abort(reason);
  await expect(run(source, [], {}, controller.signal)).rejects.toBe(reason);
});

test("runs a virtual shell script through the published shell plugin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/circuit.falstad", new TextEncoder().encode(source));
  await writeFuseFile(fs, "/render.sh", new TextEncoder().encode("falstad /circuit.falstad --format json > /state.json\n"));
  const shell = new Shell({ fs, cwd: "/" }).use(falstadCommands());
  try {
    expect(await shell.exec("sh /render.sh")).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    const state = JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/state.json")));
    expect(state.elements[1].current).toBeCloseTo(0.0025, 9);
  } finally { await shell.dispose(); }
});

test("host drawing style reaches SVG stdout and files while leaving JSON unchanged", async () => {
  const original = await run();
  const styleSvg = vi.fn((svg: string) => svg + "<!-- styled -->");
  const drawingStyle = Object.freeze({ styleSvg });
  expect(await run(source, [], { drawingStyle })).toMatchObject({ exitCode: 0, stderr: "", stdout: original.stdout + "<!-- styled -->" });
  const file = await run(source, ["-o", "drawing.svg"], { drawingStyle });
  expect(file).toMatchObject({ exitCode: 0, stderr: "", stdout: "" });
  expect(new TextDecoder().decode(await readFuseFile(file.fs, "/drawing.svg"))).toBe(original.stdout + "<!-- styled -->");
  expect(styleSvg.mock.calls).toEqual([[original.stdout], [original.stdout]]);
  const json = await run(source, ["--format", "json"], { drawingStyle });
  expect(json).toMatchObject({ exitCode: 0, stderr: "", stdout: (await run(source, ["--format", "json"])).stdout });
  expect(styleSvg).toHaveBeenCalledTimes(2);
});

test("oversized styled SVG writes neither stdout nor the output file", async () => {
  const original = await run();
  const suffix = "<!-- 漢字 -->";
  const options = {
    drawingStyle: Object.freeze({ styleSvg: (svg: string) => svg + suffix }),
    limits: { maxOutputBytes: new TextEncoder().encode(original.stdout + suffix).length - 1 }
  };
  for (const args of [[], ["-o", "input.falstad"]]) {
    const result = await run(source, args, options);
    expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("output byte limit") });
    expect(new TextDecoder().decode(await readFuseFile(result.fs, "/input.falstad"))).toBe(source);
  }
});
