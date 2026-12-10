import { describe, expect, it } from "vitest";
import { parseRuntime, runtimeConfigScope } from "./runtime.js";

describe("host runtime", () => {
  it.each(["docker", "podman"])("rejects the removed %s backend", (type) => {
    expect(() => parseRuntime({ type })).toThrow();
  });
  it("does not offer container configuration", () => {
    for (const field of [
      "image",
      "dockerfile",
      "build_context",
      "engine",
      "network",
      "extra_args",
      "build_args",
      "mounts"
    ]) {
      expect(runtimeConfigScope.schema).not.toHaveProperty(field);
    }
  });
});
