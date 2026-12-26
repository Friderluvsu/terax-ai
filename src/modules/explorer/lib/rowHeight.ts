/**
 * The row height closest to `height` that is a whole number of screen pixels at
 * this zoom. Otherwise every row starts at another fraction of a pixel, and its
 * text jumps by one whenever the row moves to another place in the list.
 */
export function wholePixelHeight(
  height: number,
  zoom: number,
  pixelRatio: number,
): number {
  const scale = zoom * pixelRatio;
  if (!(scale > 0)) return height;
  return Math.max(1, Math.round(height * scale)) / scale;
}
