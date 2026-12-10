import { Audio, defineSchema, File, Image } from "tiny-stdio-mcp-server";
import { createHttpServer, type HttpServer } from "./http-server.js";
export { installInMemoryHttp, nodeFetch } from "tiny-oauth-test-server/test-support";

const TEST_PNG_BASE64 = "iVBORw0KGgo=";
const TEST_MP3_BASE64 = "SUQzBAAAAAA=";

export function createTestMcpServer(
  options: Partial<{
    name: string;
    version: string;
    enableJsonResponse: boolean;
    sessionIdGenerator: (() => string) | undefined;
    oauth: import("./http-server.js").TinyHttpMcpServerOAuthOptions;
  }> = {}
): HttpServer {
  const emptySchema = defineSchema({});
  const textSchema = defineSchema({
    text: { type: "string" }
  });

  return (
    createHttpServer({
      name: options.name ?? "conformance-test-server",
      version: options.version ?? "1.0.0",
      ...(hasOwnProperty(options, "enableJsonResponse")
        ? { enableJsonResponse: options.enableJsonResponse }
        : {}),
      ...(hasOwnProperty(options, "sessionIdGenerator")
        ? { sessionIdGenerator: options.sessionIdGenerator }
        : {}),
      ...(hasOwnProperty(options, "oauth") ? { oauth: options.oauth } : {})
    })
      .tool("echo", "Echo input text", textSchema, ({ text }) => String(text))
      .tool("reverse", "Reverse input text", textSchema, ({ text }) =>
        String(text).split("").reverse().join("")
      )
      .tool("uppercase", "Uppercase input text", textSchema, ({ text }) =>
        String(text).toUpperCase()
      )
      .tool(
        "get_user",
        "Return a test user object",
        defineSchema({ id: { type: "string" } }),
        ({ id }) => ({
          id: String(id),
          name: "Alice",
          role: "admin"
        }),
        {
          type: "object",
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            role: { type: "string" }
          },
          required: ["id", "name", "role"],
          additionalProperties: false
        }
      )
      // Deliberately untyped fixture: exercises legacy JSON-array text fallback.
      .tool("get_list", "Return a numeric array", emptySchema, () => [1, 2, 3])
      .tool("get_image", "Return an image block", emptySchema, () =>
        Image.fromBase64(TEST_PNG_BASE64, "image/png")
      )
      .tool("get_audio", "Return an audio block", emptySchema, () =>
        Audio.fromBase64(TEST_MP3_BASE64, "audio/mpeg")
      )
      .tool("get_file", "Return a file block", emptySchema, () =>
        File.fromText("hello,world", "text/csv")
      )
      .tool("get_mixed", "Return multiple content blocks", emptySchema, () => [
        Image.fromBase64(TEST_PNG_BASE64, "image/png"),
        "Caption for the image",
        File.fromText("notes")
      ])
      .tool("throw_sync", "Throw synchronously", emptySchema, () => {
        throw new Error("sync boom");
      })
      .tool("throw_async", "Throw asynchronously", emptySchema, async () => {
        throw new Error("async boom");
      })
      .tool("empty_result", "Return undefined", emptySchema, () => undefined)
      .tool("slow", "Resolve slowly", emptySchema, async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return "done";
      })
      .tool("large_output", "Return 100KB of text", emptySchema, () => "x".repeat(100_000))
  );
}

function hasOwnProperty(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}
