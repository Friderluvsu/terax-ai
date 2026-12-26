/**
 * Icons are `data:` images, which the webview still loads asynchronously: one
 * set for the first time paints nothing for a frame or two. This keeps each icon
 * once it has loaded, so callers can show only what will paint at once.
 */
const ready = new Map<string, HTMLImageElement>();
const loading = new Map<string, Promise<void>>();

export function iconReady(url: string): boolean {
  return ready.has(url) || typeof Image === "undefined";
}

/** Loads an icon ahead of its use. Settles even if it cannot be decoded. */
export function warmIcon(url: string): Promise<void> {
  if (!url || iconReady(url)) return Promise.resolve();
  const pending = loading.get(url);
  if (pending) return pending;
  const image = new Image();
  const load = new Promise<void>((resolve) => {
    const done = () => {
      // Held on to, or the webview may drop it and load it again.
      ready.set(url, image);
      loading.delete(url);
      resolve();
    };
    image.onload = done;
    image.onerror = done;
  });
  loading.set(url, load);
  image.src = url;
  return load;
}
