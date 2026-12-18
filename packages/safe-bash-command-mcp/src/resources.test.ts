import { afterEach, expect, it, vi } from "vitest";
import { accessRemoteMcpResources, type RemoteMcpResourceRequest } from "./resources.js";

const { client, transport } = vi.hoisted(() => ({
  client: {
    connect: vi.fn(async () => ({})),
    close: vi.fn(async () => {}),
    listResources: vi.fn(),
    listResourceTemplates: vi.fn(),
    readResource: vi.fn()
  },
  transport: { dispose: vi.fn(), closed: Promise.resolve() }
}));
vi.mock("tiny-mcp-client", async original => ({
  ...await original<typeof import("tiny-mcp-client")>(),
  McpClient: vi.fn(function () { return client; }),
  HttpTransport: vi.fn(function () { return transport; })
}));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

const server = { name: "resources", url: "https://example.test/mcp" };
const cases = [
  { request: { operation: "list", cursor: "current" }, method: "listResources", params: { cursor: "current" }, data: { resources: [{ uri: "urn:example", name: "example" }] } },
  { request: { operation: "templates", cursor: "current" }, method: "listResourceTemplates", params: { cursor: "current" }, data: { resourceTemplates: [{ uriTemplate: "urn:{name}", name: "example" }] } },
  { request: { operation: "read", uri: "urn:example" }, method: "readResource", params: { uri: "urn:example" }, data: { contents: [{ uri: "urn:example", text: "example" }] } }
] satisfies { request: RemoteMcpResourceRequest; method: "listResources" | "listResourceTemplates" | "readResource"; params: object; data: object }[];

for (const cancellation of ["caller", "deadline"] as const) {
  it.each(cases)(`rejects $method after ${cancellation} cancellation without cloning or retrying`, async ({ request, method, params, data }) => {
    const controller = new AbortController();
    const reason = cancellation === "caller" ? new Error("caller cancelled") : new DOMException("deadline expired", "TimeoutError");
    const timeout = cancellation === "deadline" ? vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal) : undefined;
    const entered = Promise.withResolvers<void>();
    const response = Promise.withResolvers<object>();
    client[method].mockImplementationOnce(() => { entered.resolve(); return response.promise; });
    const pending = accessRemoteMcpResources(server, request, cancellation === "caller"
      ? { signal: controller.signal } : { requestTimeoutMs: 25 });
    const rejected = expect(pending).rejects.toBe(reason);
    await entered.promise;
    const clone = vi.spyOn(globalThis, "structuredClone");
    controller.abort(reason);
    response.resolve(data);
    await rejected;
    expect(clone).not.toHaveBeenCalled();
    expect(client[method]).toHaveBeenCalledExactlyOnceWith(params, { signal: controller.signal });
    expect(client.listResources.mock.calls.length + client.listResourceTemplates.mock.calls.length + client.readResource.mock.calls.length).toBe(1);
    expect(client.connect).toHaveBeenCalledOnce();
    expect(client.close).toHaveBeenCalledOnce();
    expect(transport.dispose).toHaveBeenCalledOnce();
    if (timeout) expect(timeout).toHaveBeenCalledWith(25);
  });
}

it.each(cases)("preserves and isolates $method results and cleans up", async ({ request, method, params, data }) => {
  const result = { ...data, nextCursor: "next", _meta: { nested: { value: "original" } } };
  const response = Promise.withResolvers<typeof result>();
  client[method].mockReturnValueOnce(response.promise);
  const pending = accessRemoteMcpResources(server, request);
  response.resolve(result);
  const actual = await pending;
  expect(actual).toEqual(result);
  expect(actual).not.toBe(result);
  result._meta.nested.value = "changed";
  expect(actual._meta).toEqual({ nested: { value: "original" } });
  expect(client[method]).toHaveBeenCalledExactlyOnceWith(params, {});
  expect(client.close).toHaveBeenCalledOnce();
  expect(transport.dispose).toHaveBeenCalledOnce();
});
