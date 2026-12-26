export type Box = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** The edge of a new pane it opens from: the outer one, away from the split. */
export type OpenEdge = "left" | "right" | "top" | "bottom";

export type PaneMotion =
  | { readonly kind: "grow"; readonly leaf: string; readonly from: Box }
  | { readonly kind: "shrink"; readonly leaf: string; readonly from: Box }
  | { readonly kind: "open"; readonly leaf: string; readonly edge: OpenEdge };

/** Differences this small are rounding, not a layout change. */
const EPSILON = 1;

function contains(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x - EPSILON &&
    inner.y >= outer.y - EPSILON &&
    inner.x + inner.width <= outer.x + outer.width + EPSILON &&
    inner.y + inner.height <= outer.y + outer.height + EPSILON
  );
}

function openEdge(donor: Box, box: Box): OpenEdge {
  if (donor.width - box.width > donor.height - box.height)
    return box.x - donor.x > EPSILON ? "right" : "left";
  return box.y - donor.y > EPSILON ? "bottom" : "top";
}

/**
 * What moves when a tab's panes change. A pane that takes over space grows into
 * it. A pane split off another one opens from its outer edge at its final size,
 * because a terminal picks its first grid from the size it is born with. A pane
 * that gives space away changes at once, because its text has to fit right
 * then; one coming back from the zoom leaves a cover that shrinks onto it.
 */
export function planPaneMotion(
  before: ReadonlyMap<string, Box>,
  after: ReadonlyMap<string, Box>,
  unzoomed = false,
): PaneMotion[] {
  const plan: PaneMotion[] = [];
  for (const [leaf, box] of after) {
    const old = before.get(leaf);
    if (old) {
      const grew =
        box.width - old.width > EPSILON || box.height - old.height > EPSILON;
      if (grew && contains(box, old))
        plan.push({ kind: "grow", leaf, from: old });
      // The other panes were there all along, behind the zoomed one.
      else if (unzoomed && !grew && contains(old, box))
        return [{ kind: "shrink", leaf, from: old }];
      continue;
    }
    const donor = [...before.values()].find((b) => contains(b, box));
    if (donor) plan.push({ kind: "open", leaf, edge: openEdge(donor, box) });
  }
  return plan;
}
