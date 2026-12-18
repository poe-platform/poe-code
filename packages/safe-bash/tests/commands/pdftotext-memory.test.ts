/// <reference lib="es2024.promise" />
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { pdftotextCommands } from "../../src/commands/pdftotext/index.js";
import { setup } from "../shell/helpers.js";

for (const name of ["pdftotext", "pdftohtml"]) test(`${name} shares caller memory through installed direct and nested readers`, async t => {
  const { shell, fs, commands } = setup({ cwd: "/", env: { TMPDIR: "/scratch" } });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  shell.use(pdftotextCommands());
  const doc = PdfDocument.create(), page = doc.addPage([32, 32]);
  page.drawText("hello", { x: 2, y: 20, size: 8 });
  page.drawImage(doc.embedRgbImage(2, 2, new Uint8Array(12).fill(80)), { x: 1, y: 1, width: 2, height: 2 });
  const input = doc.save(), original = new TextEncoder().encode("KEEP");
  const html = name === "pdftohtml", destination = html ? "/out.xml" : "/out.txt";
  const maximum = 17 * 1024 * 1024 + 123;
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", input);
  const command = commands.get(name)!;
  for (const stdin of [false, true]) {
    const args = [html ? "-xml" : "-layout", stdin ? "-" : "/in.pdf", destination];
    const options = stdin ? { stdin: input } : {};
    const script = [name, ...args].join(" ");
    commands.register(command, { replace: true });
    await writeFuseFile(fs, destination, original);
    if (html) await writeFuseFile(fs, "/out-1_1.png", original);
    for (const maxMemoryBytes of [0, 512, 128 * 1024]) {
      await assert.rejects(shell.exec(script, { ...options, limits: { maxMemoryBytes } }), /memory/i);
      assert.deepEqual(await readFuseFile(fs, destination), original);
      if (html) assert.deepEqual(await readFuseFile(fs, "/out-1_1.png"), original);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    const result = await shell.exec(script, { ...options, limits: { maxMemoryBytes: maximum } });
    assert.equal(result.exitCode, 0, result.stderr);
    const output = await readFuseFile(fs, destination), text = new TextDecoder().decode(output);
    if (html) {
      assert.equal(text.split("<page ").length - 1, 1);
      assert.match(text, /<text [^>]*>hello<\/text>/);
      assert.match(text, /src="out-1_1.png"/);
      const png = Buffer.from(await readFuseFile(fs, "/out-1_1.png"));
      assert.equal(png.readUInt32BE(16), 2); assert.equal(png.readUInt32BE(20), 2);
      assert.equal(png[24], 8); assert.equal(png[25], 2);
      const compressed: Uint8Array[] = [];
      for (let offset = 8; offset < png.length;) {
        const length = png.readUInt32BE(offset);
        if (png.toString("ascii", offset + 4, offset + 8) === "IDAT") compressed.push(png.subarray(offset + 8, offset + 8 + length));
        offset += length + 12;
      }
      assert.deepEqual([...inflateSync(Buffer.concat(compressed))], [0, 80, 80, 80, 80, 80, 80, 0, 80, 80, 80, 80, 80, 80]);
    } else assert.equal(text, "hello\n\f");

    const attachment = html ? await readFuseFile(fs, "/out-1_1.png") : undefined;
    let held = 0, live = 0, reservations = 0, cancel = false, entered = false;
    let controller = new AbortController(), settled = Promise.withResolvers<void>();
    const reason = new Error("cancel admitted text reader");
    commands.register({ ...command, async execute(context) {
      entered = true;
      const budget = context.memoryBudget!;
      try { return await command.execute({ ...context, memoryBudget: { reserve(bytes) {
        const release = budget.reserve(bytes);
        live += bytes; reservations++;
        if (cancel && bytes > 0) controller.abort(reason);
        let released = false;
        return () => { if (!released) { released = true; live -= bytes; } release(); };
      } } }); }
      finally { settled.resolve(); }
    } }, { replace: true });
    commands.register({ name: "read-text", async execute(context) {
      const release = context.memoryBudget!.reserve(held);
      try { return await context.invoke!(name, args); }
      finally { release(); }
    } }, { replace: true });
    for (const mode of ["held", "success", "cancel"]) {
      await writeFuseFile(fs, destination, original);
      if (html) await writeFuseFile(fs, "/out-1_1.png", original);
      held = mode === "held" ? maximum : 123;
      cancel = mode === "cancel";
      entered = false; reservations = 0;
      settled = Promise.withResolvers<void>(); controller = new AbortController();
      const run = shell.exec("read-text", { ...options, signal: controller.signal, limits: { maxMemoryBytes: maximum } });
      if (mode === "success") {
        assert.equal((await run).exitCode, 0);
        assert.ok(reservations > 0);
        assert.deepEqual(await readFuseFile(fs, destination), output);
      } else {
        await assert.rejects(run, mode === "cancel" ? /cancel admitted text reader/ : /memory/i);
      }
      if (entered) await settled.promise;
      if (mode !== "success") assert.deepEqual(await readFuseFile(fs, destination), original);
      if (html) assert.deepEqual(await readFuseFile(fs, "/out-1_1.png"), mode === "success" ? attachment : original);
      assert.equal(live, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    cancel = false;
    await assert.rejects(shell.exec("read-text", { ...options, limits: { maxCommands: 1, maxMemoryBytes: maximum } }), /maxCommands/);
    assert.deepEqual(await readFuseFile(fs, destination), original);
  }
});
