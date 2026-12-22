import assert from "node:assert/strict";

/** `list[index]`, failing the test with a clear message (not a TypeError) when there is no such item. */
export function nth<T>(list: ArrayLike<T> | undefined, index: number): T {
  const item = list?.[index];
  assert.ok(item !== undefined, `expected an item at index ${index}`);
  return item;
}
