/** Surfaces belong to one retained pixel iterator, keyed by its sampler cache.
 * Weak keys let completion, failure and cancellation retire the whole cache. */
export const retainedWindowScratch = new WeakMap<object, { rgba?: Uint8Array }>();
