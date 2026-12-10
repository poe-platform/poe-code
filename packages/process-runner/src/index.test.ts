import { expect, it } from "vitest";
import * as api from "./index.js";
import { hostExecutionEnvFactory } from "./host/host-execution-env.js";
import { createHostRunner } from "./host/host-runner.js";

it("exposes host execution, mocks, and workspace transfer", () => {
  expect(Object.keys(api).sort()).toEqual(
    [
      "createHostRunner",
      "createMockRunner",
      "createMockRunnerByCommand",
      "downloadWorkspace",
      "hostExecutionEnvFactory",
      "uploadWorkspace"
    ].sort()
  );
  expect(api.createHostRunner).toBe(createHostRunner);
  expect(api.hostExecutionEnvFactory).toBe(hostExecutionEnvFactory);
});
