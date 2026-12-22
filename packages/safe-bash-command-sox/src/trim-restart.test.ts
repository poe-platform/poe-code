import { expect, it, onTestFinished } from "vitest";
import {
  createMemoryFuseFileSystem,
  readFuseDirectory,
  readFuseFile,
  writeFuseFile
} from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./trim-restart-reference.json" with { type: "json" };

const cases = [...reference.cases, ...reference.limitControls];
const checks = cases.flatMap((fixture) => {
  const outputBytes = Object.values(fixture.outputs).reduce((sum, hex) => sum + hex.length / 2, 0);
  const outputFiles = Object.keys(fixture.outputs).length;
  const limits: { limits: Partial<SoxLimits>; success: boolean }[] = [
    { limits: { maxOutputBytes: outputBytes, maxFiles: outputFiles }, success: true },
    { limits: { maxOutputBytes: outputBytes - 1 }, success: false },
    { limits: { maxSamples: 1 }, success: false },
    { limits: { maxWorkSamples: 1 }, success: false },
    ...(outputFiles > 1 ? [{ limits: { maxFiles: outputFiles - 1 }, success: false }] : [])
  ];
  if (fixture.name.startsWith("end-relative-trim/") || fixture.name.startsWith("absolute-trim/"))
    limits.push({ limits: { maxWorkSamples: 3500 }, success: outputFiles === 1 });
  if (fixture.name === "trim-rate-repeat/split")
    limits.push({ limits: { maxSamples: 1536 }, success: false });
  return limits.map((check) => ({ fixture, ...check,
    name: `${fixture.name}/${JSON.stringify(check.limits)}` }));
});

it.each(checks)("matches recorded outputs and preserves destinations: $name", async ({ fixture, limits, success }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/input.wav", Buffer.from(reference.inputHex, "hex"));
  const sentinels = Object.fromEntries(["clip01.wav", "clip02.wav", "clip03.wav", "out.wav", "keep.wav"]
    .map((name) => [name, Buffer.from("sentinel:" + name).toString("hex")]));
  for (const [name, hex] of Object.entries(sentinels)) await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const stdout: Uint8Array[] = [];
  const result = await createSoxCommand({ limits }).execute({
    command: "sox",
    args: fixture.args,
    cwd: "/",
    env: {},
    fs,
    signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes) => { stdout.push(bytes.slice()); } },
    // Warning-count differences are separate from restart position anchoring.
    stderr: { write: async () => {} }
  } satisfies CommandContext);
  expect(result.exitCode).toBe(success ? 0 : 1);
  expect(Buffer.concat(stdout)).toHaveLength(0);
  const names = (await readFuseDirectory(fs, "/")).map((entry) => new TextDecoder().decode(entry.name));
  const outputs = success ? { ...sentinels, ...fixture.outputs } : sentinels;
  expect(names.sort()).toEqual(["input.wav", ...Object.keys(outputs)].sort());
  expect(Buffer.from(await readFuseFile(fs, "/input.wav")).toString("hex")).toBe(reference.inputHex);
  for (const [name, hex] of Object.entries(outputs)) {
    expect(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex")).toBe(hex);
  }
});
