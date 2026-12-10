import { expect, it, vi } from "vitest";
import { createSupervisor, startManagedProcess } from "./index.js";

it("rejects old container specs before launching a daemon or process", async () => {
  const spawnDaemon = vi.fn();
  const spec = {
    id: "old",
    command: "must-not-run",
    restart: "never" as const,
    docker: { image: "node:22" }
  };
  await expect(startManagedProcess({ baseDir: "/unused", spec, spawnDaemon })).rejects.toThrow(
    "Container execution is no longer supported"
  );
  expect(spawnDaemon).not.toHaveBeenCalled();
  expect(() => createSupervisor({ spec, stateDir: "/unused" })).toThrow(
    "Container execution is no longer supported"
  );
});
