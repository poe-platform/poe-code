import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

function pdf(payloadSize) {
  let text = "%PDF-1.4\n";
  const offsets = [0];
  for (const body of [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>",
    `<< /Length ${payloadSize} >>\nstream\n${"x".repeat(payloadSize)}\nendstream`,
  ]) {
    offsets.push(text.length);
    text += `${offsets.length - 1} 0 obj\n${body}\nendobj\n`;
  }
  const xref = text.length;
  text += `xref\n0 5\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) text += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(text + `trailer << /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

for (const size of [1024 * 1024, 4 * 1024 * 1024]) {
  test(`PDF operand collection batches provider reads for ${size} payload bytes`, { skip: !WebAssembly.Suspending }, async () => {
    const input = pdf(size);
    const raw = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/in.pdf", input);
    const reads = [];
    const fs = { ...raw, async read(ino, fh, offset, length, options) {
      reads.push([offset, length]);
      return raw.read(ino, fh, offset, length, options);
    } };
    const bash = new RustWasmBash({ fs, cwd: "/", forceNative: true });
    try {
      for (const command of ["qpdf --show-npages /in.pdf", "pdftk /in.pdf dump_data"]) {
        reads.length = 0;
        const result = await bash.exec(command, { limits: { maxInputBytes: input.length, maxMemoryBytes: 256 * 1024 * 1024 } });
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, command.startsWith("pdftk") ? "Warning: no info dictionary found\n" : "");
        if (command.startsWith("qpdf")) assert.equal(result.stdout, "1\n");
        else assert.ok(result.stdout.includes("NumberOfPages: 1\n"), result.stdout);
        // Four extra requests ramp from 4 KiB to 64 KiB without changing
        // the collection's allocation growth sequence.
        assert.equal(reads.length, Math.ceil(input.length / 65536) + 4, command);
        assert.ok(reads.every(([offset, length]) => length > 0 && length <= 65536 && offset + BigInt(length) <= BigInt(input.length)));
        assert.equal(bash._companion, null);
        assert.deepEqual(Buffer.from(await readFuseFile(raw, "/in.pdf")), input);
      }
    } finally { await bash.dispose(); }
  });
}

for (const mode of ["short", "replacement", "input-limit", "memory-limit", "read-error", "cancel", "cleanup-error"]) {
  test(`PDF operand collection preserves ${mode} and retires provider handles`, { skip: !WebAssembly.Suspending }, async () => {
    const input = pdf(131072);
    const raw = createMemoryFuseFileSystem();
    await writeFuseFile(raw, "/in.pdf", input);
    const controller = new AbortController();
    const cancelled = new Error("cancelled PDF read");
    let reads = 0, opened = 0, released = 0, acquired = 0, forgotten = 0;
    const fs = {
      ...raw,
      async lookup(...args) { const result = await raw.lookup(...args); acquired++; return result; },
      async forget(ino, count) { await raw.forget(ino, count); forgotten += Number(count); },
      async openSnapshot(...args) { const fh = await raw.openSnapshot(...args); opened++; return fh; },
      async open(...args) { const fh = await raw.open(...args); opened++; return fh; },
      async release(...args) {
        await raw.release(...args);
        released++;
        if (mode === "cleanup-error") throw new Error("EIO: injected PDF cleanup failure");
      },
      async read(ino, fh, offset, length, options) {
        reads++;
        if (reads === 1 && mode === "replacement") {
          await removeFusePath(raw, "/in.pdf");
          await writeFuseFile(raw, "/in.pdf", Buffer.from("replacement"));
        }
        if (reads >= 2 && mode === "read-error") throw new Error("EIO: injected PDF read failure");
        if (reads === 2 && mode === "cancel") controller.abort(cancelled);
        return raw.read(ino, fh, offset, mode === "short" ? Math.min(length, 997) : length, options);
      },
    };
    const bash = new RustWasmBash({ fs, cwd: "/", forceNative: true });
    try {
      const operation = bash.exec("qpdf --show-npages /in.pdf", {
        signal: controller.signal,
        limits: { maxInputBytes: input.length - (mode === "input-limit" ? 1 : 0), maxMemoryBytes: mode === "memory-limit" ? 1 : 4 * 1024 * 1024 },
      });
      if (mode === "cancel") await assert.rejects(operation, error => error === cancelled);
      else if (mode === "input-limit") await assert.rejects(operation, { limit: "maxInputBytes" });
      else {
        const result = await operation;
        if (mode === "short" || mode === "replacement") {
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "1\n", ""]);
          assert.equal(reads, Math.ceil(input.length / (mode === "short" ? 997 : 65536)) + (mode === "short" ? 0 : 4));
        } else {
          assert.notEqual(result.exitCode, 0);
          assert.equal(result.stdout, "");
          assert.ok(result.stderr.includes(mode === "memory-limit" ? "working-memory" : "cannot open"), result.stderr);
        }
      }
      if (mode === "input-limit" || mode === "memory-limit") assert.equal(reads, 0);
      assert.equal(opened, released);
      assert.ok(opened > 0);
      assert.equal(acquired, forgotten);
      assert.equal(bash._companion, null);
      assert.deepEqual(Buffer.from(await readFuseFile(raw, "/in.pdf")), mode === "replacement" ? Buffer.from("replacement") : input);
    } finally { await bash.dispose(); }
  });
}
