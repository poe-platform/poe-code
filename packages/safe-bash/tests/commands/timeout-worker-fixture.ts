import type { VirtualShellPlugin } from "../../src/contracts/index.js";
import { readFuseFile, resolveFusePath } from "@poe-code/safe-fs/runtime-core";
import { parentPort } from "node:worker_threads";

export function cancelledOpenCommands(): VirtualShellPlugin {
  return { name: "worker-cancelled-open-test", setup(host) {
    host.commands.register({ name: "cancelled-open-child", async execute(context) {
      if (!parentPort) throw new Error("This command requires its declared worker module");
      const controller = new AbortController(), reason = new Error("Cancel delivered open reply");
      const post = parentPort.postMessage.bind(parentPort);
      let openRequest: number | undefined, closes = 0;
      parentPort.postMessage = message => {
        if (message.kind === "call" && message.operation === "open") openRequest = message.id;
        if (message.kind === "call" && message.operation === "release") closes++;
        post(message);
      };
      const cancelReply = (message: { kind: string; id?: number }) => {
        if (message.kind === "reply" && message.id === openRequest) controller.abort(reason);
      };
      parentPort.on("message", cancelReply);
      try {
        const file = await resolveFusePath(context.fs, "/file");
        try {
          await context.fs.open(file.ino, { access: "read", signal: controller.signal });
          throw new Error("Cancelled open unexpectedly succeeded");
        } catch (error) { if (error !== reason) throw error; }
        finally { await file.forget(); }
        await context.stdout.write(new TextEncoder().encode(JSON.stringify({ closes })));
        return { exitCode: 9 };
      } finally {
        parentPort.removeListener("message", cancelReply);
        parentPort.postMessage = post;
      }
    } });
  } };
}

export function workerCommands(): VirtualShellPlugin {
  return { name: "worker-test", setup(host) {
    host.commands.register({ name: "busy-child", async execute(context) {
      await context.stdout.write(new TextEncoder().encode("started"));
      // This loop deliberately cannot observe a cancellation message.
      for (;;) { /* retired by terminating its worker */ }
    } });
  } };
}

export function collisionCommands(): VirtualShellPlugin {
  return { name: "worker-collision-test", setup(host) {
    for (const name of ["__timeout_worker_entry", "__timeout_worker_entry-"]) {
      host.commands.register({ name, async execute(context) {
        await context.stdout.write(new TextEncoder().encode(name));
        return { exitCode: 9 };
      } });
    }
  } };
}

export function omittedOptionsCommands(): VirtualShellPlugin {
  return { name: "worker-omitted-options-test", setup(host) {
    host.commands.register({ name: "optional-position-child", async execute(context) {
      const file = await resolveFusePath(context.fs, "/file");
      try {
        await context.fs.getattr(file.ino);
        await context.fs.getattr(file.ino, undefined);
        await context.fs.getattr(file.ino, undefined, undefined);
        await context.fs.setattr!(file.ino, { size: 0n });
        await context.fs.setattr!(file.ino, { size: 0n }, undefined);
        await context.fs.setattr!(file.ino, { size: 0n }, undefined, undefined);
      } finally { await file.forget(); }
      return { exitCode: 9 };
    } });
    host.commands.register({ name: "omitted-options-child", async execute(context) {
      const bytes = await readFuseFile(context.fs, "/file", undefined);
      await context.stdout.write(bytes);
      return { exitCode: 9 };
    } });
  } };
}

export function nativeFilesystemCommands(): VirtualShellPlugin {
  return { name: "worker-native-filesystem-test", setup(host) {
    host.commands.register({ name: "late-append-child", async execute(context) {
      if (!parentPort) throw new Error("This command requires its declared worker module");
      const controller = new AbortController();
      const post = parentPort.postMessage.bind(parentPort);
      let request: number | undefined;
      parentPort.postMessage = message => {
        if (message.kind === "call" && message.operation === "append") request = message.id;
        post(message);
      };
      const cancelReply = (message: { kind: string; id?: number }) => {
        if (message.kind === "reply" && message.id === request) controller.abort(new Error("after append commit"));
      };
      parentPort.on("message", cancelReply);
      const file = await resolveFusePath(context.fs, "/file");
      const handle = await context.fs.open(file.ino, { access: "readwrite" });
      try {
        const receipt = await context.fs.append!(file.ino, handle, new TextEncoder().encode(" new"), { signal: controller.signal });
        await context.stdout.write(new TextEncoder().encode(`${receipt.count}:${receipt.position}:${controller.signal.aborted}`));
        return { exitCode: 0 };
      } finally {
        parentPort.removeListener("message", cancelReply);
        parentPort.postMessage = post;
        await context.fs.release(file.ino, handle);
        await file.forget();
      }
    } });
    host.commands.register({ name: "publication-child", async execute(context) {
      let pulled = 0, closed = 0;
      const bytes = { async *[Symbol.asyncIterator]() {
        try { for (const value of ["one", "two", "three"]) { pulled++; yield new TextEncoder().encode(value); } }
        finally { closed++; }
      } };
      const receipt = await context.fs.publish!(context.fs.root, new TextEncoder().encode("published"), bytes, { expected: null });
      try {
        const stat = await context.fs.getattr(receipt.ino);
        let refused = false;
        try {
          await context.fs.publish!(context.fs.root, new TextEncoder().encode("published"), {
            async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("uncommitted"); throw null; },
          }, { expected: stat.revision! });
        } catch (error) { if (error !== null) throw error; refused = true; }
        if (!refused) throw new Error("Worker lost publication source failure");
        await context.stdout.write(new TextEncoder().encode(`${pulled}:${closed}:${stat.size}`));
        return { exitCode: 0 };
      } finally { await context.fs.forget(receipt.ino, 1); }
    } });
    host.commands.register({ name: "publication-close-child", async execute(context) {
      let closed = 0;
      try {
        await context.fs.publish!(context.fs.root, new TextEncoder().encode("closing"), {
          [Symbol.asyncIterator]() { return {
            async next() { return { done: false, value: new Uint8Array([1]) }; },
            async return() { closed++; throw null; },
          }; },
        }, { expected: null });
        throw new Error("Expected source cleanup failure");
      } catch (error) { if (error !== null) throw error; }
      await context.stdout.write(new TextEncoder().encode(String(closed)));
      return { exitCode: 0 };
    } });
  } };
}
