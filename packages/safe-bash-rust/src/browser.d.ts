import type { RustWasmBash, RustWasmBashOptions } from "./index.js";
export type * from "./index.js";
export { ShellLimitError } from "./index.js";
export function createRustWasmBash(options?: RustWasmBashOptions): Promise<RustWasmBash>;
