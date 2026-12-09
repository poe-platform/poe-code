import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFs } from "../../packages/config-mutations/testing/native.js";
const openHost = vi.hoisted(() => vi.fn());

const createAgentSessionMock = vi.hoisted(() => vi.fn());
const sendMessageMock = vi.hoisted(() => vi.fn());
const getHistoryMock = vi.hoisted(() => vi.fn());
const disposeMock = vi.hoisted(() => vi.fn());

vi.mock("@poe-code/safe-fs/fs/real", () => ({ openRealFuseFileSystem: openHost }));

vi.mock("@poe-code/poe-agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@poe-code/poe-agent")>();
  return {
    ...actual,
    createAgentSession: createAgentSessionMock
  };
});

const { spawnPoeAgentWithAcp } = await import("./poe-agent.js");
await import("@poe-code/poe-agent");

const homeDir = "/home/test";

describe("poe-agent default config filesystem", () => {
  beforeEach(() => {
    openHost.mockReset();
    createAgentSessionMock.mockReset();
    sendMessageMock.mockReset();
    getHistoryMock.mockReset();
    disposeMock.mockReset();

    sendMessageMock.mockImplementation(
      async (_prompt: string, options?: { onSessionUpdate?: (update: unknown) => void }) => {
        options?.onSessionUpdate?.({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "hi" }
        });
        return { role: "assistant", content: "hi" };
      }
    );
    getHistoryMock.mockReturnValue([
      { role: "user", content: "say hi" },
      { role: "assistant", content: "hi" }
    ]);
    disposeMock.mockResolvedValue(undefined);
    createAgentSessionMock.mockResolvedValue({
      sendMessage: sendMessageMock,
      getHistory: getHistoryMock,
      whenIdle: vi.fn(async () => {}),
      dispose: disposeMock
    });
  });

  it("reads plugin config through the default filesystem without crashing", async () => {
    const fs = await createFs({
      [`${homeDir}/.poe-code/config.json`]: `${JSON.stringify({ agent: { plugins: [{ name: "memory" }] } })}\n`
    });
    const destroy = vi.spyOn(fs, "destroy");
    disposeMock.mockImplementation(async () => {
      expect(destroy).not.toHaveBeenCalled();
    });
    openHost.mockResolvedValue(fs);

    const { done } = spawnPoeAgentWithAcp({
      model: "test-model",
      prompt: "say hi",
      cwd: "/workspace/project",
      homeDir
    });

    await expect(done).resolves.toMatchObject({ exitCode: 0, stdout: "hi\n" });
    expect(destroy).toHaveBeenCalledOnce();
    expect(createAgentSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({ pluginsConfig: [{ name: "memory" }] })
    );
  });
  it("borrows injected native storage through session persistence", async () => {
    const fs = await createFs(),
      destroy = vi.spyOn(fs, "destroy");
    const { done } = spawnPoeAgentWithAcp({
      model: "test-model",
      prompt: "say hi",
      cwd: "/workspace",
      homeDir,
      fs
    });
    await expect(done).resolves.toMatchObject({ exitCode: 0 });
    expect(destroy).not.toHaveBeenCalled();
    expect(openHost).not.toHaveBeenCalled();
  });
  it("closes owned storage when configuration loading fails", async () => {
    const fs = await createFs(),
      failure = new Error("config denied");
    const destroy = vi.fn(async () => {
      throw new Error("cleanup failed");
    });
    openHost.mockResolvedValue({
      ...fs,
      lookup: async () => {
        throw failure;
      },
      destroy
    });
    await expect(
      spawnPoeAgentWithAcp({ model: "test-model", prompt: "hi", cwd: "/workspace", homeDir }).done
    ).rejects.toBe(failure);
    expect(destroy).toHaveBeenCalledOnce();
    expect(createAgentSessionMock).not.toHaveBeenCalled();
  });
});
