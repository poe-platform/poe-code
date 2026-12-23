import { expect, it, vi } from "vitest";
import { existsSync } from "node:fs";

vi.mock("ts-morph", () => {
  throw new Error("The configuration runtime must not load the schema compiler");
});

it("keeps build-time compiler files out of the publication dependency scan", () => {
  expect(existsSync(new URL("../dist/index.js", import.meta.url))).toBe(true);
  expect(existsSync(new URL("../dist/compile", import.meta.url))).toBe(false);
  expect(existsSync(new URL("../dist/types.compile-check.js", import.meta.url))).toBe(false);
});

it("exposes configuration without loading build-time schema compilation", async () => {
  const config = await import("./index.js");
  expect(config.createConfigStore).toBeTypeOf("function");
  expect(config.defineScope).toBeTypeOf("function");
  expect(config).not.toHaveProperty("compileConfigSchemaFromEntrypoints");
  expect(config).not.toHaveProperty("compileConfigSchemaFromSourceTexts");
});
