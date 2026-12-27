import { expect, it } from "vitest";
import { keepsOrder } from "./splitGroupKey";

it("asks for a new group only when panes that stay change places", () => {
  expect(keepsOrder([1, 2, 3], [1, 2, 3])).toBe(true);
  expect(keepsOrder([1, 2], [1, 9, 2])).toBe(true);
  expect(keepsOrder([1, 2, 3], [1, 3])).toBe(true);
  expect(keepsOrder([1, 2], [2, 1])).toBe(false);
  expect(keepsOrder([9, 7, 3], [3, 7])).toBe(false);
  expect(keepsOrder([1, 2], [3, 4])).toBe(true);
});
