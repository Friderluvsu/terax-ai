import "./styles/globals.css";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLayoutEffect } from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";
import { prepareStartup } from "./app/startup";
import { USE_CUSTOM_WINDOW_CONTROLS } from "./lib/platform";
import { terminalDiagnosticsEnabled } from "@/modules/terminal/lib/terminalDiagnosticsEnabled";

if (USE_CUSTOM_WINDOW_CONTROLS) {
  document.documentElement.dataset.chrome = "borderless";
}

// Render-instrumentation overlay, opt-in: `VITE_REACT_SCAN=true pnpm dev`.
// Dev-only dynamic import so it never reaches the production bundle.
if (import.meta.env.DEV && import.meta.env.VITE_REACT_SCAN === "true") {
  const { scan } = await import("react-scan");
  scan({ enabled: true });
}

// Real-application benchmark (scripts/app-lab): scenario flags must be in force before any
// terminal module reads them. Removed entirely unless the build sets TERAX_BENCH=1.
if (__TERAX_BENCH__) {
  const { installBenchEarly } = await import("@/bench/early");
  await installBenchEarly();
}

await prepareStartup();

// Window starts hidden (per tauri.conf.json) so users never see a transparent
// shadow-only frame. It opens as soon as React has committed the shell: a hidden
// page does not paint, so waiting any longer only delays the first frame.
const showWindow = () => {
  getCurrentWindow()
    .show()
    .catch((e) => console.error("window.show failed:", e));
};

function ShowWindow() {
  useLayoutEffect(showWindow, []);
  return null;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <>
    <App />
    <ShowWindow />
  </>,
);
// Safety net: if the first show somehow fails to take effect, force again.
setTimeout(showWindow, 500);

if (terminalDiagnosticsEnabled()) {
  void import("@/modules/terminal/lib/terminalDiagnostics").then(
    (diagnostics) => diagnostics.installTerminalDiagnostics(),
  );
}
