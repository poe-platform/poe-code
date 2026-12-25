export type EreResource =
  | "patternBytes"
  | "subjectBytes"
  | "work"
  | "states"
  | "allocationUnits"
  | "captureBytes"
  | "captureSlots";

export type EreLimits = Readonly<Record<EreResource, number>>;
export type EreUsage = Readonly<Record<EreResource, number>>;

export interface EreExpansionBounds {
  readonly maxExpansionBytes: number;
  readonly maxExpansionFields: number;
}

export interface EreFragment {
  readonly text: string;
  readonly literal: boolean;
}

export interface EreByteFragment {
  readonly bytes: Uint8Array;
  readonly literal: boolean;
}

export type EreByteResult = EreNoMatch | {
  readonly matched: true;
  readonly captures: readonly (EreSpan | null)[];
  readonly values: readonly Uint8Array[];
};

export interface EreSpan {
  readonly start: number;
  readonly end: number;
}

export interface EreMatch {
  readonly matched: true;
  readonly captures: readonly (EreSpan | null)[];
  readonly values: readonly string[];
}

export interface EreNoMatch {
  readonly matched: false;
  readonly captures: readonly [];
  readonly values: readonly [];
}

export type EreResult = EreMatch | EreNoMatch;

export interface EreProgram {
  readonly bytes?: boolean;
  readonly unicodeLocale?: boolean;
  readonly backreferences?: boolean;
  readonly ascii: boolean;
  readonly pattern: string;
  readonly groups: number;
}

export interface EreNodeBase {
  readonly nullable: boolean;
  readonly captured: boolean;
}

export type EreNode = EreNodeBase & (
  | { readonly kind: "empty" | "dot" | "start" | "end" }
  | { readonly kind: "wordBoundary"; readonly assertion: "b" | "B" | "<" | ">" }
  | { readonly kind: "backreference"; readonly index: number; readonly insensitive: boolean }
  | { readonly kind: "literal"; readonly code: number; readonly insensitive: boolean }
  | { readonly kind: "set"; readonly members: readonly boolean[]; readonly nonAscii: boolean; readonly unicode?: { readonly collation?: Intl.Collator | undefined; readonly equivalence?: Intl.Collator | undefined; readonly equivalents?: readonly string[]; readonly asciiClasses?: boolean; readonly ranges: readonly (readonly [number, number])[]; readonly classes: readonly string[]; readonly negate: boolean; readonly insensitive: boolean } }
  | { readonly kind: "sequence" | "alternative"; readonly children: readonly EreNode[] }
  | { readonly kind: "group"; readonly index: number; readonly child: EreNode }
  | { readonly kind: "repeat"; readonly child: EreNode; readonly min: number; readonly max: number }
);
