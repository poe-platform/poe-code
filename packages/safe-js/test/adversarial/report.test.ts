import { describe, expect, it } from "vitest";

import { minimizeSource } from "./report.js";

describe("adversarial reproducer minimization", () => {
  it("removes source lines while preserving the failure predicate", () => {
    const minimized = minimizeSource(
      "const unused = 1;\nthrow target;\nconst extra = 2;",
      (source) => source.includes("throw target;")
    );

    expect(minimized).toBe("throw target;");
  });
});
