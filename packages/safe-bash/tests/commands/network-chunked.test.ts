import assert from "node:assert/strict";
import { createServer, type Socket } from "node:net";
import test from "node:test";
import { run } from "./network/helpers.js";

// Recorded curl 8.5.0: an unfinished chunk returns 18; a complete response returns 0.
for (const [body, exitCode] of [["6\r\nabc", 18], ["3\r\nabc\r\n0\r\n\r\n", 0], ["z\r\n", 8]] as const) {
  test(`explicit Node transport preserves chunk framing status ${exitCode}`, async () => {
    const sockets = new Set<Socket>();
    const server = createServer(socket => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n" + body));
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    try {
      const result = await run(["-sS", `http://127.0.0.1:${address.port}/`]);
      assert.equal(result.exitCode, exitCode, result.stderr.toString());
      if (exitCode === 0) assert.equal(result.stdout.toString(), "abc");
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
}
