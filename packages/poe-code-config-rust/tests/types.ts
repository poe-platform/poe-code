import * as own from "../dist/index.js";
import * as original from "@poe-code/poe-code-config";
import * as compiler from "../../poe-code-config/src/compile/schema-compiler.js";
const forward:typeof original=own;
const reverse:Pick<typeof own,keyof typeof original>=original;
const compilerForward:typeof compiler=own;
const compilerReverse:Pick<typeof own,keyof typeof compiler>=compiler;
void [forward,reverse,compilerForward,compilerReverse];
