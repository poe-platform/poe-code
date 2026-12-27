import type { Value } from './value.js';
import type { Variables } from './variable.js';

/** Directory selection and publication progress belongs to its shell AST frame. */
export interface DirectoryChangeState {
  kind: 'directory-change';
  script: number; list: number; command: number;
  phase: 'prepare' | 'resolve' | 'commit' | 'oldpwd' | 'pwd' | 'print' | 'complete';
  name: 'cd' | 'pushd' | 'popd';
  args: Value[];
  assignments: Variables;
  plan: null | {
    physical: boolean; origin: string; target: string; print: boolean;
    candidates: { path: string; print: boolean }[];
  };
  candidate: number;
  segment: number;
  parts: string[];
  path: string | null;
  previous?: Value | null;
  check?: string;
  error: { code: string; message: string } | null;
  status: number;
}
