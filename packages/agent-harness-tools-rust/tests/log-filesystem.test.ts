import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs/fs/memory";
import { mkdirFusePath, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { streamLogFile, waitForExit } from "../src/log-stream.js";

vi.mock("../src/native.js", () => ({ native: {
  harnessSafeJobId: () => true,
  harnessUtf8Prefix: (bytes: Uint8Array) => bytes.length,
  harnessDecimalExitCode: () => 7
} }));

it("reads job output and exit status through a caller-owned native filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tmp/poe-jobs", { recursive: true });
  await writeFuseFile(fs, "/tmp/poe-jobs/test.log", new TextEncoder().encode("log\n"));
  await writeFuseFile(fs, "/tmp/poe-jobs/test.exit", new TextEncoder().encode("7"));
  const destroy = vi.spyOn(fs, "destroy");
  try {
    const chunks = [];
    for await (const chunk of streamLogFile({ fs }, "test", { follow: false })) chunks.push(chunk);
    expect(chunks).toEqual([{ byteOffset: 0, data: "log\n" }]);
    expect(await waitForExit({ fs }, "test")).toEqual({ exitCode: 7 });
    expect(destroy).not.toHaveBeenCalled();
  } finally { await fs.destroy(); }
});
