import { expect, it, vi } from "vitest";

vi.mock("ts-morph", () => {
  throw new Error("The configuration runtime must not load the schema compiler");
});

it("exposes configuration without loading build-time schema compilation", async () => {
  const config = await import("./index.js");
  expect(config.createConfigStore).toBeTypeOf("function");
  expect(config.defineScope).toBeTypeOf("function");
  expect(config).not.toHaveProperty("compileConfigSchemaFromEntrypoints");
  expect(config).not.toHaveProperty("compileConfigSchemaFromSourceTexts");
});
