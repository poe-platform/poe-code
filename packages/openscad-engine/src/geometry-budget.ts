export interface GeometryOptions {
  signal?: AbortSignal;
  maxVertices?: number;
  maxFaces?: number;
  maxOperations?: number;
}

/** Cumulative admission includes intermediate CSG fragments, not just the output. */
export class GeometryBudget {
  private vertices = 0;
  private faces = 0;
  private operations = 0;
  private nextYield = 4096;
  readonly maxVertices: number;
  readonly maxFaces: number;
  readonly maxOperations: number;

  constructor(readonly options: GeometryOptions) {
    for (const name of ["maxVertices", "maxFaces", "maxOperations"] as const) {
      const value = options[name];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError(`${name} must be a nonnegative safe integer`);
    }
    this.maxVertices = options.maxVertices ?? 2_000_000;
    this.maxFaces = options.maxFaces ?? 1_000_000;
    this.maxOperations = options.maxOperations ?? 20_000_000;
    options.signal?.throwIfAborted();
  }

  allocate(vertices: number, faces: number): void {
    this.vertices += vertices; this.faces += faces;
    if (!(this.vertices <= this.maxVertices)) throw new RangeError("geometry vertex limit exceeded");
    if (!(this.faces <= this.maxFaces)) throw new RangeError("geometry face limit exceeded");
  }

  step(cost = 1): boolean {
    this.options.signal?.throwIfAborted();
    this.operations += cost;
    if (!(this.operations <= this.maxOperations)) throw new RangeError("geometry operation limit exceeded");
    if (this.operations < this.nextYield) return false;
    this.nextYield = this.operations + 4096;
    return true;
  }
}
