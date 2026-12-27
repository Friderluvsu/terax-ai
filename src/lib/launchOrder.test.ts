import { expect, it } from "vitest";
import { LAUNCH_ORDER_LAST, launchOrder } from "./launchOrder";

it("orders rows top to bottom and lets the far ones enter together", () => {
  expect(launchOrder(3)).toEqual({ "--launch-i": 3 });
  expect(launchOrder(500)).toEqual(LAUNCH_ORDER_LAST);
});
