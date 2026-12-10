import { describe, expect, it, vi, afterEach } from "vitest";
import { resolvePromptDocument } from "./prompt-document.js";
import { symlinkFusePath, renameFusePath, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createFs as createMemFs } from "../../../tests/helpers/fuse-filesystem.js";

const { open } = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('#config-extends-filesystem', () => ({ openDefaultFileSystem: open }));
afterEach(() => { open.mockReset(); });

async function withObjectPrototypeProperties<T>(
  properties: Record<string, unknown>,
  callback: () => Promise<T> | T
): Promise<T> {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(properties)) {
    originals.set(key, Object.getOwnPropertyDescriptor(Object.prototype, key));
    Object.defineProperty(Object.prototype, key, {
      configurable: true,
      value,
      writable: true
    });
  }

  try {
    return await callback();
  } finally {
    for (const [key, descriptor] of originals) {
      if (descriptor === undefined) {
        delete (Object.prototype as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(Object.prototype, key, descriptor);
      }
    }
  }
}

describe("resolvePromptDocument", () => {
  it("keeps inherited reads under the retained root when its pathname is replaced", async () => {
    const fs = await createMemFs({ '/workspace/review.md': 'Review {{> rules}}', '/workspace/rules.md': 'original' });
    const read = fs.read.bind(fs);
    let replaced = false;
    vi.spyOn(fs, 'read').mockImplementation(async (...args) => {
      if (!replaced) {
        replaced = true;
        await renameFusePath(fs, '/workspace', '/moved');
        await mkdirFusePath(fs, '/workspace');
        await writeFuseFile(fs, '/workspace/rules.md', new TextEncoder().encode('foreign'));
      }
      return read(...args);
    });
    const destroy = vi.spyOn(fs, 'destroy');
    await expect(resolvePromptDocument({ cwd: '/workspace', filePath: 'review.md', fs }))
      .resolves.toMatchObject({ prompt: 'Review original' });
    expect(destroy).not.toHaveBeenCalled();
  });

  it.each(['success', 'read failure'] as const)('closes the owned host session after %s', async outcome => {
    const fs = await createMemFs({ '/workspace/review.md': 'Review' });
    open.mockResolvedValue(fs);
    const destroy = vi.spyOn(fs, 'destroy');
    const failure = new Error('read failed');
    if (outcome === 'read failure') vi.spyOn(fs, 'read').mockRejectedValue(failure);
    const result = resolvePromptDocument({ cwd: '/workspace', filePath: 'review.md' });
    if (outcome === 'success') await expect(result).resolves.toMatchObject({ prompt: 'Review' });
    else await expect(result).rejects.toBe(failure);
    expect(open).toHaveBeenCalledWith('/');
    expect(destroy).toHaveBeenCalledOnce();
  });

  it('preserves a read failure when owned-session cleanup also fails', async () => {
    const fs = await createMemFs({ '/workspace/review.md': 'Review' });
    open.mockResolvedValue(fs);
    const failure = new Error('read failed');
    vi.spyOn(fs, 'read').mockRejectedValue(failure);
    const destroy = vi.spyOn(fs, 'destroy').mockRejectedValue(new Error('cleanup failed'));
    try {
      await expect(resolvePromptDocument({ cwd: '/workspace', filePath: 'review.md' })).rejects.toBe(failure);
    } finally { destroy.mockRestore(); }
  });

  it("does not treat inherited read error codes as missing optional documents", async () => {
    const fs = await createMemFs({ '/workspace/review.md': 'Review' });
    fs.read = async () => { throw new Error("document read denied"); };

    await withObjectPrototypeProperties({ code: "ENOENT" }, async () => {
      await expect(
        resolvePromptDocument({
          cwd: "/workspace",
          filePath: "review.md",
          optional: true,
          fs
        })
      ).rejects.toThrow("document read denied");
    });
  });

  it("allows files whose real paths stay inside resolved configured roots", async () => {
    const fs = await createMemFs({ '/private/var/tmp/workspace/bases/review.md': 'Base prompt' });
    await symlinkFusePath(fs, '/private/var', '/var');

    await expect(
      resolvePromptDocument({
        cwd: "/var/tmp/workspace",
        filePath: "review.md",
        optional: true,
        basePaths: ["/var/tmp/workspace/bases"],
        fs
      })
    ).resolves.toMatchObject({
      prompt: "Base prompt",
      chain: ["/var/tmp/workspace/review.md", "/var/tmp/workspace/bases/review.md"]
    });
  });
});
