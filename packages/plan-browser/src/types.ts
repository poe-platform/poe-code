export type PlanKind =
  | "plan"
  | "pipeline"
  | "experiment"
  | "ralph"
  | "superintendent"
  | "superintendent-base";

export type PlanFormat = "markdown" | "yaml";
export type PlanReadiness = "draft" | "ready";

export interface SavedForLaterMetadata {
  reason?: string;
}

export interface PlanEntry {
  path: string;
  absolutePath: string;
  kind: PlanKind;
  typeLabel: string;
  runner?: "pipeline" | "experiment" | "ralph" | "superintendent";
  detail: string;
  format: PlanFormat;
  title: string;
  updatedAt: number;
  readiness: PlanReadiness;
  schemaUrl?: string;
  savedForLater?: SavedForLaterMetadata;
}
