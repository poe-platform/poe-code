import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, shellValueFromBytes, type FuseFileSystem } from "safe-bash-contracts";
import { run } from "./test-helpers.js";

// SafeFS passes Unix names as octets. Its memory backend stores UTF-8 names;
// encode each component losslessly there to expose a byte-capable test filesystem.
function fixture(): FuseFileSystem {
  const memory = createMemoryFuseFileSystem();
  const name = (bytes: Uint8Array) => Buffer.from(Buffer.from(bytes).toString("hex"));
  return { ...memory,
    lookup: (parent, bytes, options) => memory.lookup(parent, name(bytes), options),
    create: (parent, bytes, options) => memory.create!(parent, name(bytes), options),
    mkdir: (parent, bytes, options) => memory.mkdir!(parent, name(bytes), options),
    unlink: (parent, bytes, options) => memory.unlink!(parent, name(bytes), options),
    rename: (from, source, to, target, options) => memory.rename!(from, name(source), to, name(target), options),
    async readdir(...args) {
      const page = await memory.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
}

const source = Uint8Array.of(47, 255), destination = Uint8Array.of(47, 254);
const content = Uint8Array.of(1, 0, 255), old = Uint8Array.of(7);

for (const bytes of [source, Buffer.from("/é"), Buffer.from("/\ufeffname")]) test(`install preserves operand octets ${bytes}`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, new BytePath(bytes), content);
  await writeFuseFile(fs, "/�", old);
  const target = bytes === source ? destination : Buffer.from("/copy");
  const values = createCommandArguments(["-v", shellValueFromBytes(bytes), shellValueFromBytes(target)]);
  const result = await run(values.args, fs, {}, { argumentValues: values });
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: bytes === source ? "'/'$'\\377' -> '/'$'\\376'\n" : bytes[1] === 195 ? "'/'$'\\303\\251' -> '/copy'\n" : "'/'$'\\357\\273\\277''name' -> '/copy'\n" });
  assert.deepEqual(await readFuseFile(fs, new BytePath(target)), content);
  assert.deepEqual(await readFuseFile(fs, "/�"), old);
  assert.equal((await statFusePath(fs, new BytePath(target))).mode! & 0o7777, 0o755);
});

for (const backup of ["existing", "numbered"]) test(`install ${backup} backups match exact name octets`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/source", content);
  await writeFuseFile(fs, new BytePath(destination), old);
  const previous = new BytePath(Buffer.concat([destination, Buffer.from(".~2~")]));
  await writeFuseFile(fs, previous, Uint8Array.of(2));
  await writeFuseFile(fs, "/�.~9~", Uint8Array.of(9));
  const values = createCommandArguments([`--backup=${backup}`, "/source", shellValueFromBytes(destination)]);
  assert.deepEqual(await run(values.args, fs, {}, { argumentValues: values }), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, new BytePath(destination)), content);
  assert.deepEqual(await readFuseFile(fs, new BytePath(Buffer.concat([destination, Buffer.from(".~3~")]))), old);
  assert.deepEqual(await readFuseFile(fs, previous), Uint8Array.of(2));
  assert.deepEqual(await readFuseFile(fs, "/�.~9~"), Uint8Array.of(9));
});

for (const flag of ["-t", "-vt", "--target-directory=", "--tar="]) test(`install raw target with ${flag}`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, new BytePath(source), content);
  const target = Uint8Array.of(254);
  const option = flag === "-t" ? [flag, shellValueFromBytes(target)] : [shellValueFromBytes(Buffer.concat([Buffer.from(flag), target]))];
  const values = createCommandArguments(["-D", ...option, shellValueFromBytes(source)]);
  const result = await run(values.args, fs, {}, { argumentValues: values });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, flag === "-vt" ? "install: creating directory ''$'\\376'\n'/'$'\\377' -> ''$'\\376''/'$'\\377'\n" : "");
  assert.deepEqual(await readFuseFile(fs, new BytePath(Uint8Array.of(47, 254, 47, 255))), content);
});

for (const directory of [false, true]) test(`install creates byte parents with ${directory ? "-d" : "-D"}`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/source", content);
  const path = Uint8Array.of(47, 255, 47, 254);
  const values = createCommandArguments([directory ? "-d" : "-D", "-m640", ...(directory ? [] : ["/source"]), shellValueFromBytes(path)]);
  assert.deepEqual(await run(values.args, fs, {}, { argumentValues: values }), { exitCode: 0, stdout: "", stderr: "" });
  const stat = await statFusePath(fs, new BytePath(path));
  assert.equal(stat.type, directory ? "directory" : "file");
  assert.equal(stat.mode! & 0o7777, 0o640);
  if (!directory) assert.deepEqual(await readFuseFile(fs, new BytePath(path)), content);
});

for (const flag of ["-S", "-bS", "--suffix="]) test(`install raw backup suffix ${flag}`, async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/source", content);
  await writeFuseFile(fs, "/target", old);
  const option = flag === "-S" ? [flag, shellValueFromBytes(Uint8Array.of(255))] : [shellValueFromBytes(Buffer.concat([Buffer.from(flag), Uint8Array.of(255)]))];
  const values = createCommandArguments([...option, "/source", "/target"]);
  assert.deepEqual(await run(values.args, fs, {}, { argumentValues: values }), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/target"), Uint8Array.of(255)]))), old);
});

test("byte paths retain file size limits and do not create a decoded destination", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, new BytePath(source), content);
  const values = createCommandArguments([shellValueFromBytes(source), shellValueFromBytes(destination)]);
  const result = await run(values.args, fs, { limits: { maxFileBytes: 2 } }, { argumentValues: values });
  assert.deepEqual(result, { exitCode: 1, stdout: "", stderr: "install: cannot copy '/'$'\\377': File too large\n" });
  await assert.rejects(statFusePath(fs, new BytePath(destination)), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/�"), { code: "ENOENT" });
});

test("relative byte operands resolve inside cwd and hooks receive the exact destination", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/work/"), Uint8Array.of(255)])), content);
  const values = createCommandArguments([shellValueFromBytes(Uint8Array.of(255)), shellValueFromBytes(Uint8Array.of(254))]);
  const paths: Uint8Array[] = [];
  const result = await run(values.args, fs, { securityContext: { enabled: true, apply(request) {
    assert.ok(request.path instanceof BytePath);
    paths.push(request.path.bytes());
  } } }, { argumentValues: values, cwd: "/work" });
  assert.deepEqual(result, { exitCode: 0, stdout: "", stderr: "" });
  const target = Buffer.concat([Buffer.from("/work/"), Uint8Array.of(254)]);
  assert.deepEqual(paths, [new Uint8Array(target)]);
  assert.deepEqual(await readFuseFile(fs, new BytePath(target)), content);
});

test("NUL in a raw path is rejected before destination mutation", async t => {
  const fs = fixture();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, new BytePath(destination), old);
  const values = createCommandArguments([shellValueFromBytes(Uint8Array.of(47, 255, 0)), shellValueFromBytes(destination)]);
  assert.deepEqual(await run(values.args, fs, {}, { argumentValues: values }), {
    exitCode: 1, stdout: "", stderr: "install: cannot stat '/'$'\\377\\000': Invalid argument\n",
  });
  assert.deepEqual(await readFuseFile(fs, new BytePath(destination)), old);
});
