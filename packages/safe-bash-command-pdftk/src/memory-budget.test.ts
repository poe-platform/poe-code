import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createPdftkCommand } from "./index.js";

it("pdftk rejects low command and shared budgets without replacing the destination", async () => {
  const fs = createMemoryFuseFileSystem(), document = PdfDocument.create();
  document.addPage().drawText("memory budget", { x: 10, y: 20 });
  await writeFuseFile(fs, "/in.pdf", document.save());
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  const args = createCommandArguments(["in.pdf", "cat", "1east", "output", "out.pdf", "keep_first_id"]);
  const context = { command: "pdftk", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, memoryBudget,
    signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write() {} }, stderr: { async write() {} } };
  try {
    await expect(createPdftkCommand({ limits: { maxMemoryBytes: 2048 } }).execute(context)).rejects.toThrow("working-memory");
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf"))).toBe("KEEP");
    expect(memoryBudget.liveBytes).toBe(0);
    const release = memoryBudget.reserve(memoryBudget.maxMemoryBytes - 2048);
    await expect(createPdftkCommand().execute(context)).rejects.toThrow("working-memory");
    release();
    expect(memoryBudget.liveBytes).toBe(0);
    expect((await createPdftkCommand({ limits: { maxMemoryBytes: 16 * 1024 * 1024 } }).execute(context)).exitCode).toBe(0);
    const output = await readFuseFile(fs, "/out.pdf");
    expect(PdfDocument.load(output).getPage(0).getRotation()).toBe(90);
    expect(memoryBudget.liveBytes).toBe(0);
    const { memoryBudget: ignored, ...unlimited } = context;
    await createPdftkCommand().execute(unlimited);
    expect(await readFuseFile(fs, "/out.pdf")).toEqual(output);
  } finally { await fs.destroy(); }
});

it.each([false, true])("pdftk releases memory after failed stdin (cancel=%s)", async cancel => {
  const fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(1048576), controller = new AbortController();
  const reason = new Error("stop PDF input"), args = createCommandArguments(["-", "output", "out.pdf"]);
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  try {
    await expect(createPdftkCommand().execute({ command: "pdftk", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, memoryBudget,
      signal: controller.signal, stdin: { async *[Symbol.asyncIterator]() {
        yield Uint8Array.of(37); if (cancel) controller.abort(reason); throw reason;
      } }, stdout: { async write() {} }, stderr: { async write() {} } })).rejects.toBe(reason);
    expect(memoryBudget.liveBytes).toBe(0);
    expect(new TextDecoder().decode(await readFuseFile(fs, "/out.pdf"))).toBe("KEEP");
  } finally { await fs.destroy(); }
});
