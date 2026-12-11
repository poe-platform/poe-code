import http from "node:http";
import { expect, it } from "vitest";
import { installInMemoryHttp, nodeFetch } from "./test-support.js";

installInMemoryHttp();

it("keeps the in-memory response writable after middleware replaces its prototype", async () => {
  const server = http.createServer((_request, response) => {
    Object.setPrototypeOf(response, http.ServerResponse.prototype);
    response.write(String(response.writableLength));
    response.end(" buffered bytes");
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Expected a test server address");
    const response = await nodeFetch(`http://127.0.0.1:${address.port}/`);
    expect(await response.text()).toBe("0 buffered bytes");
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
