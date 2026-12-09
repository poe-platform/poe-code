import { describe, it, expect, vi } from "vitest";
import { createFs } from "../../packages/config-mutations/testing/native.js";
import { mkdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { createCliContainer } from "../cli/container.js";
import { spawnCore } from "./spawn-core.js";

const cwd = "/repo";
const homeDir = "/home/test";

async function createContainer() {
  const fs = await createFs({}, homeDir);
  await mkdirFusePath(fs, cwd, { recursive: true });
  return createCliContainer({
    fs,
    prompts: vi.fn().mockResolvedValue({}),
    env: { cwd, homeDir, variables: {} },
    logger: () => {}
  });
}

/**
 * `gaslight --agent notreal` surfaced spawn-core's internal "service" noun.
 * The spawn path must use the same agent-worded message as the CLI commands.
 */
describe("spawnCore unknown agent vocabulary", () => {
  it("says agent, not service, and lists the spawnable agents", async () => {
    const error = await spawnCore(await createContainer(), "notreal", { mode: "read" }).catch(
      (caught: Error) => caught
    );

    expect(error.message).not.toContain("service");
    expect(error.message).toContain('Unknown agent "notreal".');
    expect(error.message).toContain("Agents supporting spawn:");
  });

  it("reports a non-spawnable agent as lacking spawn rather than unknown", async () => {
    const error = await spawnCore(await createContainer(), "poe-agent", { mode: "read" }).catch(
      (caught: Error) => caught
    );

    expect(error.message).toContain('Agent "poe-agent" does not support spawn.');
    expect(error.message).toContain("poe-agent supports: configure.");
  });
});
