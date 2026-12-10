import { describe, expect, it, vi } from "vitest";
import { createFs, readText } from "../../../tests/helpers/config-filesystem.js";
import { createAgentSessionStore, type PersistedAgentSession } from "./session-store.js";
import { openRealFuseFileSystem } from "#agent-platform";

vi.mock("#agent-platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("#agent-platform")>()),
  openRealFuseFileSystem: vi.fn()
}));

const session: PersistedAgentSession = {
  version: 1,
  threadId: "one",
  model: "test",
  cwd: "/workspace",
  createdAt: "2026-12-09",
  updatedAt: "2026-12-09",
  messages: []
};
const file = "/home/test/.poe-code/sessions/one.json";

describe("native session storage lifetime", () => {
  it("borrows injected storage across load and save", async () => {
    const fs = await createFs(),
      destroy = vi.spyOn(fs, "destroy");
    const store = createAgentSessionStore({ fs, homeDir: "/home/test" });
    await store.save(session);
    expect(await store.load("one")).toEqual(session);
    expect(destroy).not.toHaveBeenCalled();
  });
  it("closes default storage after saving", async () => {
    const fs = await createFs();
    const destroy = vi.fn(async () => {
      expect(JSON.parse(await readText(fs, file))).toEqual(session);
    });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce({ ...fs, destroy });
    await createAgentSessionStore({ homeDir: "/home/test" }).save(session);
    expect(destroy).toHaveBeenCalledOnce();
  });
  it("surfaces cleanup failures even when they carry ENOENT", async () => {
    const fs = await createFs({ [file]: JSON.stringify(session) });
    const error = Object.assign(new Error("cleanup missing"), { code: "ENOENT" });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce({
      ...fs,
      destroy: async () => {
        throw error;
      }
    });
    await expect(createAgentSessionStore({ homeDir: "/home/test" }).load("one")).rejects.toBe(
      error
    );
  });
  it("retains parse failure over cleanup failure", async () => {
    const fs = await createFs({ [file]: "broken" });
    const destroy = vi.fn(async () => {
      throw new Error("cleanup failed");
    });
    vi.mocked(openRealFuseFileSystem).mockResolvedValueOnce({ ...fs, destroy });
    await expect(createAgentSessionStore({ homeDir: "/home/test" }).load("one")).rejects.toThrow(
      "Unable to parse"
    );
    expect(destroy).toHaveBeenCalledOnce();
  });
});
