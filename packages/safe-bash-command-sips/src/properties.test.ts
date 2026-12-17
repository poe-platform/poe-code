import { expect, it } from "vitest";
import sharp, { readImageMetadata } from "@poe-code/image-ast";
import { writeProperties } from "./properties.js";
import { runSipsCli } from "./index.js";

it.each(["", "héllo 世界"])("writes Unicode descriptions in standard PNG EXIF (%#)", async value => {
  const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
  const output = writeProperties(bytes, "png", new Map([["description", value]]), readImageMetadata(bytes));
  expect((await runSipsCli(["-g", "description", "in"], new Map([["in", output]]))).stdout).toBe(`in\n  description: ${value}\n`);
});

it("rejects oversized or NUL-containing metadata without changing the image", async () => {
  const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: "blue" } }).png().toBuffer();
  for (const value of ["x".repeat(65501), "a\0b"]) {
    const files = new Map([["in", bytes]]);
    expect((await runSipsCli(["-s", "artist", value, "in", "-o", "out"], files)).exitCode).toBe(1);
    expect(files).toEqual(new Map([["in", bytes]]));
  }
});

it("replaces and removes a GIF's standard comment while preserving its pixels", async () => {
  const bytes = await sharp({ create: { width: 2, height: 1, channels: 3, background: "blue" } }).gif().toBuffer();
  const files = new Map([["in", bytes]]);
  for (const description of ["first", "replacement"]) {
    expect((await runSipsCli(["-s", "description", description, "in"], files)).exitCode).toBe(0);
    expect(readImageMetadata(files.get("in")!).properties?.comment).toBe(description);
  }
  expect((await runSipsCli(["-d", "description", "in"], files)).exitCode).toBe(0);
  expect(readImageMetadata(files.get("in")!).properties?.comment).toBeUndefined();
  expect(await sharp(files.get("in")!).raw().toBuffer()).toEqual(await sharp(bytes).raw().toBuffer());
  for (const key of ["make", "dpiWidth"]) {
    const original = files.get("in");
    expect((await runSipsCli(["-s", key, "100", "in"], files)).stderr).toContain("description only");
    expect(files.get("in")).toBe(original);
  }
});
