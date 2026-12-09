export { createNodeFsBridge, getNodeFsBridgeProvider } from "./filesystem.js";
export type { NodeFsBridgeOptions, NodeFsImplementation } from "./filesystem.js";
export { mountFuseFileSystem } from "./fuse.js";
export { openRealFuseFileSystem } from "../fs/real/fuse.js";
