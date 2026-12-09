import type { Buffer } from "node:buffer";
import type { Stats } from "node:fs";
import type { createNodeFsBridge, NodeFsImplementation } from "../../src/node/filesystem.js";

declare const bridge: ReturnType<typeof createNodeFsBridge>;
const bytes: Promise<Buffer<ArrayBuffer>> = bridge.readFile("/file");
const text: Promise<string> = bridge.readFile("/file", "utf8");
const stat: Promise<Stats> = bridge.stat("/file");
const implementation: NodeFsImplementation = bridge;
void [bytes, text, stat, implementation];
