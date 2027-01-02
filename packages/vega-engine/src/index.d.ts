export type VegaStyle="native"|"default"|"light"|"dark"|"forest"|"neutral"|"base"|"handwritten"|"sketch";
export type VegaFormat="svg"|"png"|"pdf"|"html";
export interface VegaLimits {
  maxInputBytes:number;
  maxOutputBytes:number;
  maxPixels:number;
  maxOperations:number;
  maxItems:number;
}
export interface VegaOptions {
  format?:VegaFormat;
  style?:VegaStyle;
  config?:Record<string,unknown>;
  locale?:{number?:Record<string,unknown>;time?:Record<string,unknown>};
  scale?:number;
  ppi?:number;
  seed?:number;
  test?:boolean;
  baseURL?:string;
  /** Receives an absolute local path or resolved HTTP(S) URL; no default network access.
   * Rejected data loads warn and cache an empty dataset until reloaded.
   * Use signal or checkBudget for cancellation; image rejections remain errors. */
  readFile?:(path:string)=>Promise<Uint8Array>;
  signal?:AbortSignal;
  checkBudget?:()=>void;
  limits?:Partial<VegaLimits>;
  loglevel?:"error"|"warn"|"info"|"debug";
  onDiagnostic?:(message:string)=>void;
}
export declare const vegaStyles:readonly VegaStyle[];
export declare function renderVega(spec:Record<string,unknown>,options?:VegaOptions):Promise<Uint8Array>;
export interface VegaEvent {
  type:string;
  item?:Record<string,unknown>;
  x?:number;
  y?:number;
  timeStamp?:number;
  [property:string]:unknown;
}
export interface VegaView {
  render():Promise<Uint8Array>;
  resize():VegaView;
  dispatch(event:VegaEvent):Promise<Uint8Array>;
  signal(name:string):unknown;
  signal(name:string,value:unknown,options?:{force?:boolean}):VegaView;
  getState():Record<string,unknown>;
}
export declare function createVegaView(spec:Record<string,unknown>,options?:Omit<VegaOptions,"format"> & {state?:Record<string,unknown>}):VegaView;

export declare function tupleid(value:unknown):number|undefined;
export declare function isTuple(value:unknown):boolean;
