import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createHash } from "node:crypto";

import { onTestFinished, expect, it } from "vitest";
import { runMontageCli, runMontageCliSync } from "./index.js";

it.each([
  { colors: 4, hash: "43109c15ed283711e4e4f73b41c3a57f10e95ab9cb7f62bf76ad77c7f7fc7fff" },
  { colors: 8, hash: "dc733a648c674546292475e956352ac2dea73b85c8b956157868b5a930468cec" },
  { colors: 64, hash: "cd1ccfac496edc6d0eb5a4cbb5d74e67d6f4b032ba39c5335b8a50f15f7a75f5" },
])(`matches native montage with $colors colors via sync`, async ({ colors, hash }) => {
  const pixels = Array.from({ length: 64 }, (_, index) => {
    const x = index % 16, y = Math.floor(index / 16);
    return [x * 17, (x * 11 + y * 43) % 256, 255 - x * 13];
  }).flat();
  const source = Buffer.concat([Buffer.from("P6\n16 4\n255\n"), Buffer.from(pixels)]);
  const args = ["/in.ppm", ...(colors === 64 ? [] : ["-colors", String(colors)]), "-tile", "1x1", "-geometry", "+0+0", "-depth", "8", "rgb:-"];

  let output: Uint8Array;
  {
    const files = new Map([["/in.ppm", source]]);
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  expect(output.length).toBe(192);
  expect(new Set(Array.from({ length: 64 }, (_, i) => output.slice(i * 3, i * 3 + 3).join(","))).size).toBe(colors);
  expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
});

it.each([
  { args: ["-colors"], message: "missing argument for -colors" },
  { args: ["-colors", "0", "rgb:-"], message: "invalid argument for option '-colors': 0" },
  { args: ["-colors", "banana", "rgb:-"], message: "invalid argument" },
])("rejects invalid montage color counts: $args", async ({ args, message }) => {
  const fixtureFs1 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs1.destroy());
  for (const result of [
    runMontageCliSync(["xc:red", ...args], new Map()),
    await runMontageCli(["xc:red", ...args], { filesystem: (fixtureFs1), cwd: "/" })
  ]) {
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
  }
});
