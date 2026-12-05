import { loadWasm } from "#compression-wasm";
import type { RawCodecFactory, RawCodecModule } from "./types.js";

const create: RawCodecFactory = () => ({ ...new WebAssembly.Instance(loadWasm()).exports }) as unknown as RawCodecModule;
export default create;
