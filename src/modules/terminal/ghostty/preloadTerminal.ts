import { ensureMonoFontsLoaded } from "@/lib/fonts";
import { holdForFirstTerminal } from "@/lib/startupGate";
import { ensureUserFonts, planUserFonts } from "@/lib/userFonts";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { terminalBackendFor } from "@/modules/terminal/backend/selection";
import { getGhosttyCoreRuntime } from "@/modules/terminal/ghostty/GhosttyCoreRuntime";
import { getWebGpuTerminalRuntime } from "@/modules/terminal/ghostty/gpu/WebGpuTerminalRuntime";
import { preparePtyTransport } from "@/modules/terminal/lib/pty-bridge";

const FONT_PLAN_WAIT_MS = 60;

/**
 * Starts everything the first terminal waits for ahead of the first render.
 * Each part is shared and idempotent, so the session joins the work in flight; a failure
 * is dropped here because the session meets it again and reports it. Needs loaded
 * preferences: they name the font and the renderer.
 */
export async function preloadTerminal(): Promise<void> {
  holdForFirstTerminal();
  const { terminalFontFamily, terminalFontWeight, terminalRenderer } =
    usePreferencesStore.getState();
  const renderer =
    terminalBackendFor(terminalRenderer) === "ghostty-webgpu"
      ? getWebGpuTerminalRuntime()
      : import("@/modules/terminal/ghostty/webgl/WebGlTerminalSurface");
  void Promise.allSettled([
    getGhosttyCoreRuntime().preload(),
    ensureMonoFontsLoaded(),
    ensureUserFonts(terminalFontFamily, terminalFontWeight),
    renderer,
    import("@/modules/terminal/ghostty/textMotion"),
    preparePtyTransport(),
  ]);
  // Reading the font files starts once the plan is in. Rendering first would hold that
  // back until the shell is drawn, and the fonts are what the first frame waits for.
  // A scan of many fonts on a cold disk must not hold the window back, though.
  await Promise.race([
    planUserFonts(terminalFontFamily).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, FONT_PLAN_WAIT_MS)),
  ]);
}
