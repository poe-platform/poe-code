import {PandocError} from "./errors.js";
import type {StoredLuaValue,LuaReference,LuaStorage} from "./lua-storage.js";

/** A Lua error can carry any value, including a backed binary string. Keep that
 * value retained for the boundary adapter instead of materializing its payload
 * into a JavaScript Error message while the VM is executing. */
export class LuaError extends PandocError {
  scriptFailure = false;
  source?: LuaReference;
  line?: number;
  constructor(readonly value: StoredLuaValue,readonly level: number,code:"E_AST" | "E_UNSUPPORTED_FEATURE"="E_AST") {
    super(code,"convert","Lua error");
  }
  async *prefix(heap:LuaStorage):AsyncGenerator<Uint8Array> {
    if(!this.source || this.line===undefined)return;
    const size=await heap.byteLength(this.source),head=await heap.readBytes(this.source,0,Math.min(size,61));
    const encoder=new TextEncoder();
    if(head[0]===61)yield head.subarray(1);
    else if(head[0]===64) {
      if(size<=60)yield head.subarray(1);
      else {yield encoder.encode("...");yield await heap.readBytes(this.source,size-57,57);}
    } else {
      yield encoder.encode('[string "');
      const newline=head.indexOf(10),short=size<45 && newline===-1;
      yield head.subarray(0,short?size:Math.min(newline===-1?size:newline,45));
      if(!short)yield encoder.encode("...");
      yield encoder.encode('"]');
    }
    yield encoder.encode(`:${this.line}: `);
  }
}
