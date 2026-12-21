import { expect, it, onTestFinished, vi } from "vitest";
import { createInMemoryTransportPair, JsonRpcMessageLayer, McpClient } from "./internal.js";

async function clientFor(call: (params: unknown) => unknown) {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  const callback = vi.fn(() => ({ action: "decline" as const }));
  const client = new McpClient({ clientInfo: { name: "durable", version: "1" },
    capabilities: { elicitation: { form: {}, url: {} } }, onElicitationRequest: callback });
  onTestFinished(() => { server.dispose(); clientTransport.dispose(); });
  server.onRequest("server/discover", () => ({ resultType: "complete", supportedVersions: ["2026-07-28"],
    capabilities: { tools: {} }, ttlMs: 0, cacheScope: "private" }));
  server.onRequest("tools/call", call);
  await client.connect(clientTransport);
  return { client, callback };
}
const input = { resultType: "input_required", requestState: "opaque-state", inputRequests: {
  form: { method: "elicitation/create", params: { mode: "form", message: "Name?",
    requestedSchema: { type: "object", properties: { name: { type: "string" } } } } }
} };

it("detaches validated input requests and resumes on a fresh client without invoking callbacks", async () => {
  const initialCall = vi.fn(() => input);
  const first = await clientFor(initialCall);
  const suspended = await first.client.callTool({ name: "create", arguments: { count: 1 } },
    { deferInputRequests: true }).catch((error) => error);
  expect(suspended).toMatchObject({ name: "McpInputRequiredError", result: input });
  expect(first.callback).not.toHaveBeenCalled();
  expect(initialCall).toHaveBeenCalledTimes(1);
  await first.client.close();
  const resume = vi.fn(() => ({ resultType: "complete", content: [{ type: "text", text: "done" }] }));
  const second = await clientFor(resume);
  const inputResponses = { form: { action: "accept", content: { name: "Ada" } } };
  expect(await second.client.callTool({ name: "create", arguments: { count: 1 },
    requestState: suspended.result.requestState, inputResponses }, { deferInputRequests: true }))
    .toMatchObject({ content: [{ type: "text", text: "done" }] });
  expect(resume).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ requestState: "opaque-state", inputResponses }), expect.anything());
  await second.client.close();
});

it("validates malformed input before handing it to durable storage", async () => {
  const { client } = await clientFor(() => ({ ...input, inputRequests: { bad: { method: "elicitation/create", params: {} } } }));
  const error = await client.callTool({ name: "create" }, { deferInputRequests: true }).catch((error) => error);
  expect(error.name).not.toBe("McpInputRequiredError");
  expect(error).toBeInstanceOf(Error);
  await client.close();
});

it("retains callback behavior unless durable input is requested", async () => {
  const call = vi.fn().mockReturnValueOnce(input).mockReturnValue({ resultType: "complete", content: [] });
  const { client, callback } = await clientFor(call);
  expect(await client.callTool({ name: "create" })).toMatchObject({ content: [] });
  expect(callback).toHaveBeenCalledTimes(1);
  expect(call).toHaveBeenCalledTimes(2);
  await client.close();
});

it("suspends each generation without falling back to the original call", async () => {
  const call = vi.fn((params: unknown) => ({ ...input, requestState: (params as { requestState?: string }).requestState ? "second" : "first" }));
  const { client, callback } = await clientFor(call);
  const first = await client.callTool({ name: "create" }, { deferInputRequests: true }).catch((error) => error);
  const second = await client.callTool({ name: "create", requestState: first.result.requestState,
    inputResponses: { form: { action: "cancel" } } }, { deferInputRequests: true }).catch((error) => error);
  expect(first.result.requestState).toBe("first");
  expect(second.result.requestState).toBe("second");
  expect(callback).not.toHaveBeenCalled();
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls[1][0]).toMatchObject({ requestState: "first", inputResponses: { form: { action: "cancel" } } });
  await client.close();
});

it("surfaces expired continuation without attempting an original invocation", async () => {
  const call = vi.fn(() => { throw new Error("Expired request state"); });
  const { client } = await clientFor(call);
  await expect(client.callTool({ name: "create", requestState: "expired", inputResponses: { form: { action: "decline" } } },
    { deferInputRequests: true })).rejects.toThrow("Expired request state");
  expect(call).toHaveBeenCalledTimes(1);
  expect(call.mock.calls[0][0]).toMatchObject({ requestState: "expired" });
  await client.close();
});

it("does not start a continuation when the caller has cancelled", async () => {
  const call = vi.fn(() => ({ resultType: "complete", content: [] }));
  const { client } = await clientFor(call);
  const signal = AbortSignal.abort(new Error("cancelled"));
  await expect(client.callTool({ name: "create", requestState: "saved", inputResponses: {} },
    { deferInputRequests: true, signal })).rejects.toThrow("cancelled");
  expect(call).not.toHaveBeenCalled();
  await client.close();
});

it.each([{ requestState: "saved" }, { inputResponses: {} }])("rejects legacy continuation before any tool effect: %j", async (continuation) => {
  const { clientTransport, serverTransport } = createInMemoryTransportPair();
  const server = new JsonRpcMessageLayer(serverTransport.readable, serverTransport.writable);
  const client = new McpClient({ clientInfo: { name: "test", version: "1" } });
  onTestFinished(() => { server.dispose(); clientTransport.dispose(); });
  server.onRequest("initialize", () => ({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "legacy", version: "1" } }));
  const call = vi.fn(() => ({ content: [] }));
  server.onRequest("tools/call", call);
  await client.connect(clientTransport);
  await expect(client.callTool({ name: "create", ...continuation }, { deferInputRequests: true })).rejects.toThrow("continuation requires");
  expect(call).not.toHaveBeenCalled();
  // Defer alone is still compatible with a normal legacy call.
  expect(await client.callTool({ name: "normal" }, { deferInputRequests: true })).toEqual({ content: [] });
  expect(call).toHaveBeenCalledTimes(1);
  await client.close();
});
