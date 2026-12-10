import { describe, it, expect } from "vitest";
import * as own from "../dist/runtime.js";
import * as reference from "../../poe-code-config/dist/runtime.js";

for (const [name, api] of [["native companion", own], ["reference", reference]] as const) describe(name, () => {
  it("returns promises for host resolution and invalid config", async () => {
    const host = api.resolveRuntime({ cwd: "/repo", config: { runtime: api.parseRuntime(undefined) } });
    expect(host).toBeInstanceOf(Promise);
    expect(await host).toMatchObject({ runner: "host" });
    await expect(api.resolveRuntime({ cwd: "/repo", config: {} } as never)).rejects.toThrow("runtime config is required");
  });
});
