import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import { openCommandFile } from "../../src/contracts/filesystem-descriptor.js";
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import type { FuseFileSystem } from "@poe-code/safe-fs";

type Optional = {
  createDeviceFuseFileSystem(): FuseFileSystem;
  ddCommands(options?: { replace?: boolean }): import("@poe-platform/safe-bash").VirtualShellPlugin;
};

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("compiled opt-in canonical devices", { skip: selected === undefined ? "Requires current public/optional builds and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  for (const name of ["null", "zero", "random", "urandom"] as const) {
    for (const access of ["read", "write", "readwrite"] as const) {
      test(`${name}: mounted ${access} descriptor preserves the Darwin device contract`, async context => {
        const published = await import("@poe-code/safe-fs");
        const optional = await import(new URL("../../dist/optional.js", import.meta.url).href) as Optional;
        const devices = optional.createDeviceFuseFileSystem();
        assert.equal(typeof devices.open, "function");
        assert.equal((await statFusePath(devices, `/${name}`)).type, "character");
        const filesystem = published.createMountFuseFileSystem([{path:'/',core:published.createMemoryFuseFileSystem(),readOnly:false},{path:"/dev",core:devices,readOnly:false}]);
        const descriptor = await openCommandFile({ fs: filesystem, signal: new AbortController().signal, outputBudget: "independent" }, `/dev/${name}`, { access, flag: "r" });
        context.after(() => descriptor.release());
        assert.equal((await descriptor.fileInfo())?.seekable, true);
        assert.equal(typeof descriptor.probeRead, "function");
        assert.equal(await descriptor.probeRead!(), "ready");
        assert.equal(await descriptor.seekEnd(), 0n);
        const original = await descriptor.getattr();
        assert.equal(original.type, "character");
        assert.equal(original.size, 0n);
        let cursor = 0;
        if (access === "write") {
          await assert.rejects(descriptor.read(0n, 0), { code: "EBADF" });
        } else {
          const bytes = new Uint8Array(3).fill(170);
          const expected = name === "null" ? 0 : 3;
          const returned = await descriptor.read(0n, bytes.length);
          bytes.set(returned);
          assert.equal(returned.length, expected);
          cursor = expected;
          if (name === "null") assert.deepEqual(bytes, Uint8Array.of(170, 170, 170));
          if (name === "zero") assert.deepEqual(bytes, new Uint8Array(3));
          assert.equal((await descriptor.read(7n, 2)).length, name === "null" ? 0 : 2);
        }
        if (access === "read") {
          await assert.rejects(descriptor.write(0n, new Uint8Array()), { code: "EBADF" });
          await assert.rejects(descriptor.setattr({ size: 0n }), { code: "EBADF" });
          await assert.rejects(descriptor.append(new Uint8Array()), { code: "EBADF" });
        } else {
          if (name === "urandom") {
            await assert.rejects(descriptor.append(new Uint8Array()), { code: "EPERM" });
            await assert.rejects(descriptor.write(0n, new Uint8Array()), { code: "EPERM" });
            await assert.rejects(descriptor.write(7n, Uint8Array.of(1, 2)), { code: "EPERM" });
            await assert.rejects(descriptor.write(BigInt(cursor), Uint8Array.of(3)), { code: "EPERM" });
          } else {
            assert.equal(await descriptor.write(0n, new Uint8Array()), 0);
            assert.equal(await descriptor.write(7n, Uint8Array.of(1, 2)), 2);
            assert.equal(await descriptor.write(BigInt(cursor), Uint8Array.of(3)), 1);
            cursor++;
          }
          await descriptor.setattr({ size: 4096n });
        }
        await descriptor.fsync(false);
        await descriptor.fsync(true);
        assert.deepEqual(await descriptor.getattr(), original);
        await descriptor.release();
        await descriptor.release();
        await assert.rejects(descriptor.seekEnd(), { code: "EBADF" });
        await assert.rejects(descriptor.write(0n, new Uint8Array()), { code: "EBADF" });
      });
    }
  }

  for (const name of ["null", "zero", "random", "urandom"] as const) {
    for (const size of [65537, 262144]) {
      test(`${name}: public descriptor fills a ${size}-byte native-qualified read demand`, async context => {
        const published = await import("@poe-code/safe-fs");
        const optional = await import(new URL("../../dist/optional.js", import.meta.url).href) as Optional;
        const mounted = published.createMountFuseFileSystem([{path:'/',core:published.createMemoryFuseFileSystem(),readOnly:false},{path:"/dev",core:optional.createDeviceFuseFileSystem(),readOnly:false}]);
        const descriptor = await openCommandFile({ fs: mounted, signal: new AbortController().signal }, `/dev/${name}`, { access: "read", flag: "r" });
        context.after(() => descriptor.release());
        const bytes = new Uint8Array(size).fill(170);
        const expected = name === "null" ? 0 : size;
        let filled = 0;
        while (filled < bytes.length) {
          const chunk = await descriptor.read(BigInt(filled), Math.min(65536, bytes.length - filled));
          if (!chunk.length) break;
          bytes.set(chunk, filled);
          filled += chunk.length;
        }
        assert.equal(filled, expected);
        assert.equal(await descriptor.seekEnd(), 0n);
        if (name === "null") assert.equal(bytes.every(value => value === 170), true);
        if (name === "zero") assert.equal(bytes.every(value => value === 0), true);
        let positioned = 0;
        while (positioned < bytes.length) {
          const chunk = await descriptor.read(3n + BigInt(positioned), Math.min(65536, bytes.length - positioned));
          if (!chunk.length) break;
          positioned += chunk.length;
        }
        assert.equal(positioned, expected);
        assert.equal(await descriptor.seekEnd(), 0n);
        await descriptor.release();
      });

      test(`${name}: compiled dd copies one ${size}-byte device input block without a crypto-sized short read`, async context => {
        const published = await import("@poe-platform/safe-bash");
        const filesystem = await import("@poe-code/safe-fs");
        const optional = await import(new URL("../../dist/optional.js", import.meta.url).href) as Optional;
        const root = filesystem.createMemoryFuseFileSystem();
        const mounted = filesystem.createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/dev",core:optional.createDeviceFuseFileSystem(),readOnly:false}]);
        const shell = new published.Shell({ fs: mounted, limits: { maxWallClockMs: 2000, maxOutputBytes: 1048576 } }).use(published.agentCommands()).use(optional.ddCommands({ replace: true }));
        context.after(() => shell.dispose());
        const result = await shell.exec(`dd if=/dev/${name} of=/output bs=${size} count=1 status=none`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, "");
        const bytes = await readFuseFile(root, "/output");
        assert.equal(bytes.length, name === "null" ? 0 : size);
        if (name === "zero") assert.equal(bytes.every(value => value === 0), true);
      });
    }
  }

  for (const entry of ["inline", "bash", "sh"] as const) {
    test(`${entry}: explicit mounted devices work in a real virtual script`, async context => {
      const published = await import("@poe-platform/safe-bash");
      const filesystem = await import("@poe-code/safe-fs");
      const optional = await import(new URL("../../dist/optional.js", import.meta.url).href) as Optional;
      const root = filesystem.createMemoryFuseFileSystem();
      const mounted = filesystem.createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:"/dev",core:optional.createDeviceFuseFileSystem(),readOnly:false}]);
      const shell = new published.Shell({ fs: mounted, limits: { maxWallClockMs: 2000, maxOutputBytes: 65536 } }).use(published.agentCommands());
      context.after(() => shell.dispose());
      const source = "{ head -c 3 <&3; } 3</dev/zero; cat /dev/null; printf '|ready'";
      await writeFuseFile(root, "/probe.sh", new TextEncoder().encode(source));
      const result = await shell.exec(entry === "inline" ? source : `${entry} /probe.sh`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdoutBytes, Uint8Array.of(0, 0, 0, 124, 114, 101, 97, 100, 121));
    });
  }

  test("default public filesystem and shell still do not install devices", async () => {
    const published = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    assert.equal(Object.hasOwn(published, "createDeviceFuseFileSystem"), false);
    const filesystem = createMemoryFuseFileSystem();
    for (const name of ["null", "zero", "random", "urandom"]) {
      await assert.rejects(statFusePath(filesystem, `/dev/${name}`), { code: "ENOENT" });
    }
  });
});
