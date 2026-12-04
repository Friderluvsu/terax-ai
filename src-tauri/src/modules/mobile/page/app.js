"use strict";

const TOKEN_KEY = "terax-remote-token";
const TG_KEY = "terax-remote-tg";
const PREFS_KEY = "terax-remote-prefs";
const SCREEN_INTERVAL_MS = 700;
const LIST_INTERVAL_MS = 3000;
const SCREEN_LINES = 800;
const HISTORY_LINES = 5000;
const CONFIRM_MS = 3000;

const $ = (id) => document.getElementById(id);
const els = {
  tabs: $("tabs"),
  space: $("space"),
  screen: $("screen"),
  wrap: $("screen-wrap"),
  empty: $("empty"),
  toBottom: $("to-bottom"),
  input: $("input"),
  form: $("send-form"),
  toast: $("toast"),
  linkDot: $("link-dot"),
  wrapToggle: $("wrap"),
  choices: $("choices"),
  menu: $("menu"),
  menuBtn: $("menu-btn"),
  newSheet: $("new-sheet"),
  newBtn: $("new-btn"),
  closeTerm: $("close-term"),
  liveToggle: $("live-typing"),
  send: $("send"),
  sendIcon: $("send-icon"),
};

function storageGet(store, key) {
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(store, key, value) {
  try {
    store.setItem(key, value);
  } catch {}
}

function hashParams() {
  try {
    return new URLSearchParams(location.hash.slice(1));
  } catch {
    return new URLSearchParams();
  }
}

// Telegram passes launch data in the fragment; no SDK script is loaded so no third-party code runs beside the terminal.
function telegramPost(eventType, eventData) {
  const data = eventData === undefined ? "" : JSON.stringify(eventData);
  try {
    if (window.TelegramWebviewProxy?.postEvent) {
      window.TelegramWebviewProxy.postEvent(eventType, data);
    } else if (window.parent !== window) {
      window.parent.postMessage(JSON.stringify({ eventType, eventData }), "https://web.telegram.org");
    }
  } catch {}
}

function applyTelegramTheme(raw) {
  let theme;
  try {
    theme = JSON.parse(raw || "{}");
  } catch {
    return;
  }
  const root = document.documentElement;
  for (const [key, value] of Object.entries(theme)) {
    if (typeof value === "string" && /^#[0-9a-f]{3,8}$/i.test(value)) {
      root.style.setProperty(`--tg-theme-${key.replaceAll("_", "-")}`, value);
    }
  }
  if (typeof theme.bg_color === "string") {
    const hex = theme.bg_color.replace("#", "");
    const light = hex.length >= 6 && parseInt(hex.slice(0, 2), 16) + parseInt(hex.slice(2, 4), 16) + parseInt(hex.slice(4, 6), 16) > 382;
    root.style.colorScheme = light ? "light" : "dark";
  }
}

function requestedLeaf() {
  const raw = new URLSearchParams(location.search).get("leaf") ?? hashParams().get("leaf");
  const leaf = Number(raw);
  return raw !== null && Number.isSafeInteger(leaf) ? leaf : null;
}

const initialLeaf = requestedLeaf();

function takeAuth() {
  const params = hashParams();
  const key = params.get("k");
  const initData = params.get("tgWebAppData");
  if (key && /^[0-9a-f]{64}$/.test(key)) {
    storageSet(sessionStorage, TOKEN_KEY, key);
    history.replaceState(null, "", location.pathname);
    return `Bearer ${key}`;
  }
  if (initData) {
    storageSet(sessionStorage, TG_KEY, initData);
    storageSet(sessionStorage, `${TG_KEY}-theme`, params.get("tgWebAppThemeParams") || "");
  }
  const telegram = storageGet(sessionStorage, TG_KEY);
  if (telegram) {
    document.documentElement.classList.add("tg");
    applyTelegramTheme(storageGet(sessionStorage, `${TG_KEY}-theme`));
    telegramPost("web_app_ready");
    telegramPost("web_app_expand");
    telegramPost("web_app_setup_swipe_behavior", { allow_vertical_swipe: false });
    return `tma ${telegram}`;
  }
  const saved = storageGet(sessionStorage, TOKEN_KEY);
  return saved ? `Bearer ${saved}` : null;
}

const authorization = takeAuth();
function loadPrefs() {
  const defaults = { fontSize: 0, wrap: true, liveTyping: true };
  try {
    const saved = JSON.parse(storageGet(localStorage, PREFS_KEY) || "{}");
    return {
      fontSize: Number.isFinite(saved.fontSize) ? saved.fontSize : 0,
      wrap: saved.wrap !== false,
      liveTyping: saved.liveTyping !== false,
    };
  } catch {
    return defaults;
  }
}

const prefs = loadPrefs();

const state = {
  terminals: [],
  spaces: [],
  agents: [],
  leaf: null,
  live: true,
  history: false,
  spaceId: null,
  hash: null,
  cols: 80,
  stopped: false,
  stickToBottom: true,
  choicesKey: "",
  typed: "",
  typing: Promise.resolve(),
};

class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

async function api(method, params) {
  const response = await fetch(`/api/${method}`, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(params ?? {}),
    cache: "no-store",
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new ApiError(response.status, body.error || response.statusText, body);
  return body;
}

let toastTimer = 0;
function toast(message, bad) {
  els.toast.textContent = message;
  els.toast.classList.toggle("bad", Boolean(bad));
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2200);
}

function setLink(ok) {
  els.linkDot.className = `dot ${ok ? "ok" : "bad"}`;
}

function showEmpty(message) {
  els.empty.textContent = message;
  els.empty.hidden = false;
  els.screen.hidden = true;
}

function stop(message) {
  state.stopped = true;
  setLink(false);
  showEmpty(message);
  els.input.disabled = true;
  for (const button of document.querySelectorAll("footer button")) button.disabled = true;
}

function handleError(error) {
  if (error instanceof ApiError && error.status === 403 && error.body?.telegramId) {
    stop(`This Telegram account is not allowed. Enter ${error.body.telegramId} as the Telegram user ID in Terax phone access.`);
    return;
  }
  if (error instanceof ApiError && error.status === 401) {
    stop(
      authorization?.startsWith("tma ")
        ? "Telegram sign-in was rejected. Check the bot token in Terax phone access, then reopen the app from the bot."
        : "This link has expired. Turn phone access on again in Terax and scan the new QR code.",
    );
    return;
  }
  setLink(false);
}

function preferredIn(terminals) {
  return (
    terminals.find((terminal) => terminal.agentStatus === "waiting") ||
    terminals.find((terminal) => terminal.active) ||
    terminals[0] ||
    null
  );
}

function renderSpaces() {
  const spaces = new Map();
  for (const terminal of state.terminals) {
    const entry = spaces.get(terminal.spaceId) || { name: terminal.space, count: 0, waiting: false };
    entry.count += 1;
    entry.waiting ||= terminal.agentStatus === "waiting";
    spaces.set(terminal.spaceId, entry);
  }
  els.space.replaceChildren(
    ...[...spaces].map(([id, entry]) => {
      const option = document.createElement("option");
      option.value = id;
      option.textContent = `${entry.waiting ? "\u25cf " : ""}${entry.name} (${entry.count})`;
      return option;
    }),
  );
  els.space.hidden = spaces.size === 0;
  if (state.spaceId !== null) els.space.value = state.spaceId;
}

function renderTabs() {
  renderSpaces();
  els.tabs.replaceChildren(
    ...state.terminals
      .filter((terminal) => terminal.spaceId === state.spaceId)
      .map((terminal) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = terminal.cold ? "tab cold" : "tab";
        button.setAttribute("role", "tab");
        button.setAttribute("aria-selected", String(terminal.leaf === state.leaf));
        const dot = document.createElement("span");
        dot.className = `dot ${terminal.agentStatus || ""}`;
        const label = document.createElement("span");
        label.className = "label";
        label.textContent = terminal.agent ? `${terminal.agent} · ${terminal.title}` : terminal.title;
        button.append(dot, label);
        button.addEventListener("click", () => selectLeaf(terminal.leaf));
        return button;
      }),
  );
  els.tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function goLive() {
  state.live = true;
  state.history = false;
  state.stickToBottom = true;
  state.hash = null;
  els.toBottom.hidden = true;
}

function selectLeaf(leaf) {
  if (state.leaf === leaf) return;
  const terminal = state.terminals.find((item) => item.leaf === leaf);
  state.leaf = leaf;
  state.spaceId = terminal ? terminal.spaceId : state.spaceId;
  resetTyped();
  goLive();
  els.screen.textContent = "";
  renderChoices(null);
  renderTabs();
  void refreshScreen();
}

els.space.addEventListener("change", () => {
  state.spaceId = els.space.value;
  const target = preferredIn(state.terminals.filter((terminal) => terminal.spaceId === state.spaceId));
  if (target) selectLeaf(target.leaf);
  else renderTabs();
});

async function refreshList() {
  try {
    const result = await api("list");
    setLink(true);
    state.terminals = result.terminals || [];
    state.spaces = result.spaces || [];
    state.agents = result.agents || [];
    if (state.leaf === null && initialLeaf !== null && !state.usedInitial) {
      state.usedInitial = true;
      if (state.terminals.some((terminal) => terminal.leaf === initialLeaf)) state.leaf = initialLeaf;
    }
    const current = state.terminals.find((terminal) => terminal.leaf === state.leaf);
    if (current) {
      state.spaceId = current.spaceId;
    } else {
      const preferred = preferredIn(state.terminals);
      state.leaf = preferred ? preferred.leaf : null;
      state.spaceId = preferred ? preferred.spaceId : null;
      state.hash = null;
    }
    renderTabs();
    if (state.leaf === null) showEmpty("No terminals are open in Terax.");
  } catch (error) {
    handleError(error);
  }
}

function renderChoices(choices) {
  const options = choices?.options ?? [];
  const key = options.map((option) => `${option.n}:${option.label}`).join("\n");
  if (key === state.choicesKey) return;
  state.choicesKey = key;
  els.choices.hidden = options.length === 0;
  els.choices.replaceChildren(
    ...options.map((option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = option.n === choices.selected ? "selected" : "";
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = `${option.n}`;
      const label = document.createElement("span");
      label.textContent = option.label;
      button.append(n, label);
      button.addEventListener("click", () => {
        renderChoices(null);
        void send("key", { key: String(option.n) });
      });
      return button;
    }),
  );
}

function applyFont() {
  const width = els.wrap.clientWidth - 20;
  const fitted = prefs.wrap ? 13 : Math.max(6, Math.min(14, width / (state.cols * 0.61)));
  const size = prefs.fontSize > 0 ? prefs.fontSize : fitted;
  els.screen.style.fontSize = `${size.toFixed(2)}px`;
  els.screen.classList.toggle("wrap", prefs.wrap);
  els.wrapToggle.setAttribute("aria-pressed", String(prefs.wrap));
  els.liveToggle.setAttribute("aria-pressed", String(prefs.liveTyping));
  els.input.placeholder = prefs.liveTyping ? "Typing goes straight to the terminal" : "Type a command or reply";
  els.send.setAttribute("aria-label", prefs.liveTyping ? "Enter" : "Send");
  els.sendIcon.setAttribute("href", prefs.liveTyping ? "#i-return" : "#i-up");
}

function nearBottom() {
  const el = els.wrap;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 48;
}

// Reading back through history freezes the view; live updates would shift the text under the finger.
async function loadHistory() {
  if (state.history || state.leaf === null) return;
  state.history = true;
  const leaf = state.leaf;
  try {
    const result = await api("screen", { leaf, lines: HISTORY_LINES, since: null, wrap: prefs.wrap });
    if (leaf !== state.leaf || state.live || !result.text) return;
    const fromBottom = els.wrap.scrollHeight - els.wrap.scrollTop;
    els.screen.textContent = result.text;
    els.wrap.scrollTop = els.wrap.scrollHeight - fromBottom;
  } catch (error) {
    handleError(error);
  }
}

async function refreshScreen() {
  if (state.stopped || state.leaf === null || document.hidden || !state.live) return;
  const leaf = state.leaf;
  try {
    const result = await api("screen", { leaf, lines: SCREEN_LINES, since: state.hash, wrap: prefs.wrap });
    setLink(true);
    if (leaf !== state.leaf || result.unchanged || !state.live) return;
    if (result.starting) {
      state.hash = null;
      renderChoices(null);
      showEmpty("Starting terminal");
      return;
    }
    state.hash = result.hash;
    if (result.cols && result.cols !== state.cols) {
      state.cols = result.cols;
      applyFont();
    }
    els.empty.hidden = true;
    els.screen.hidden = false;
    els.screen.textContent = result.text;
    renderChoices(result.choices);
    if (state.stickToBottom) els.wrap.scrollTop = els.wrap.scrollHeight;
  } catch (error) {
    handleError(error);
  }
}

async function send(method, params) {
  if (state.leaf === null) return false;
  try {
    await api(method, { leaf: state.leaf, ...params });
    if (!state.live) {
      goLive();
      els.wrap.scrollTop = els.wrap.scrollHeight;
    }
    setTimeout(refreshScreen, 120);
    return true;
  } catch (error) {
    handleError(error);
    toast(error.message || "Could not send", true);
    return false;
  }
}

// Mobile keyboards shrink only the visual viewport; pin the layout to it so the composer stays above the keyboard.
function fitViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const root = document.documentElement;
  root.style.setProperty("--vv-height", `${Math.round(viewport.height)}px`);
  root.style.setProperty("--vv-top", `${Math.round(viewport.offsetTop)}px`);
  root.classList.toggle("keyboard", window.innerHeight - viewport.height > 120 || document.activeElement === els.input);
  if (state.stickToBottom) els.wrap.scrollTop = els.wrap.scrollHeight;
}

window.visualViewport?.addEventListener("resize", fitViewport);
window.visualViewport?.addEventListener("scroll", fitViewport);
els.input.addEventListener("focus", fitViewport);
els.input.addEventListener("blur", fitViewport);

function savePrefs() {
  storageSet(localStorage, PREFS_KEY, JSON.stringify(prefs));
  applyFont();
}

function autosize() {
  els.input.style.height = "auto";
  els.input.style.height = `${Math.min(els.input.scrollHeight, 120)}px`;
}

function resetTyped() {
  state.typed = "";
  els.input.value = "";
  autosize();
}

function typedDelta(from, to) {
  const a = Array.from(from);
  const b = Array.from(to);
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same += 1;
  return "\x7f".repeat(a.length - same) + b.slice(same).join("");
}

// Mirrors the textarea into the terminal as it changes; requests stay in order.
function syncTyped() {
  state.typing = state.typing.then(async () => {
    const target = els.input.value;
    const delta = typedDelta(state.typed, target);
    if (delta === "") return;
    if (await send("send", { text: delta, enter: false })) state.typed = target;
  });
  return state.typing;
}

els.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (prefs.liveTyping) {
    await syncTyped();
    if (await send("key", { key: "enter" })) resetTyped();
    return;
  }
  const text = els.input.value;
  if (await send("send", { text, enter: true })) {
    els.input.value = "";
    autosize();
  }
});

els.input.addEventListener("input", (event) => {
  autosize();
  if (prefs.liveTyping && !event.isComposing) void syncTyped();
});
els.input.addEventListener("compositionend", () => {
  if (prefs.liveTyping) void syncTyped();
});
els.input.addEventListener("keydown", (event) => {
  if (prefs.liveTyping && event.key === "Backspace" && els.input.value === "") {
    event.preventDefault();
    void send("key", { key: "backspace" });
    return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    els.form.requestSubmit();
  }
});

for (const button of document.querySelectorAll("[data-key]")) {
  button.addEventListener("click", async () => {
    if (prefs.liveTyping) {
      await syncTyped();
      resetTyped();
    }
    void send("key", { key: button.dataset.key });
  });
}

$("font-down").addEventListener("click", () => {
  const current = parseFloat(els.screen.style.fontSize) || 11;
  prefs.fontSize = Math.max(5, current - 1);
  savePrefs();
});
$("font-up").addEventListener("click", () => {
  const current = parseFloat(els.screen.style.fontSize) || 11;
  prefs.fontSize = Math.min(22, current + 1);
  savePrefs();
});
els.wrapToggle.addEventListener("click", () => {
  prefs.wrap = !prefs.wrap;
  state.hash = null;
  savePrefs();
});
els.liveToggle.addEventListener("click", () => {
  prefs.liveTyping = !prefs.liveTyping;
  resetTyped();
  savePrefs();
});

els.wrap.addEventListener("scroll", () => {
  if (nearBottom()) {
    if (!state.live) {
      goLive();
      void refreshScreen();
    }
    return;
  }
  state.live = false;
  state.stickToBottom = false;
  els.toBottom.hidden = false;
  if (els.wrap.scrollTop < els.wrap.clientHeight) void loadHistory();
});
els.toBottom.addEventListener("click", () => {
  goLive();
  els.wrap.scrollTop = els.wrap.scrollHeight;
  void refreshScreen();
});

function setOpen(sheet, button, open) {
  sheet.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
}

function closeSheets() {
  setOpen(els.menu, els.menuBtn, false);
  setOpen(els.newSheet, els.newBtn, false);
  disarmClose();
}

function currentSpaceId() {
  return state.spaceId ?? state.spaces[0]?.id ?? null;
}

async function createTerminal(agent) {
  closeSheets();
  const spaceId = currentSpaceId();
  if (spaceId === null) return;
  try {
    const { tab } = await api("new", { spaceId, agent, from: state.leaf });
    for (let attempt = 0; attempt < 10; attempt++) {
      await refreshList();
      const created = state.terminals.find((terminal) => terminal.tab === tab);
      if (created) {
        selectLeaf(created.leaf);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  } catch (error) {
    handleError(error);
    toast(error.message || "Could not open a terminal", true);
  }
}

function renderNewSheet() {
  const options = [{ id: null, label: "Shell" }, ...state.agents];
  els.newSheet.replaceChildren(
    ...options.map((option) => {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role", "menuitem");
      button.textContent = option.id === null ? "Shell" : option.label;
      button.addEventListener("click", () => void createTerminal(option.id));
      return button;
    }),
  );
}

els.newBtn.addEventListener("click", () => {
  const open = els.newSheet.hidden;
  closeSheets();
  if (open) renderNewSheet();
  setOpen(els.newSheet, els.newBtn, open);
});
els.menuBtn.addEventListener("click", () => {
  const open = els.menu.hidden;
  closeSheets();
  setOpen(els.menu, els.menuBtn, open);
});
els.wrap.addEventListener("pointerdown", closeSheets);

let closeTimer = 0;
function disarmClose() {
  clearTimeout(closeTimer);
  els.closeTerm.classList.remove("armed");
  els.closeTerm.textContent = "Close terminal";
}

els.closeTerm.addEventListener("click", async () => {
  if (state.leaf === null) return;
  if (!els.closeTerm.classList.contains("armed")) {
    els.closeTerm.classList.add("armed");
    els.closeTerm.textContent = "Tap again to close";
    clearTimeout(closeTimer);
    closeTimer = setTimeout(disarmClose, CONFIRM_MS);
    return;
  }
  const leaf = state.leaf;
  closeSheets();
  try {
    await api("close", { leaf });
    state.leaf = null;
    els.screen.textContent = "";
    renderChoices(null);
    await refreshList();
  } catch (error) {
    handleError(error);
    toast(error.message || "Could not close", true);
  }
});

window.addEventListener("resize", applyFont);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void refreshList();
    void refreshScreen();
  }
});

function loop(fn, interval) {
  const tick = async () => {
    if (state.stopped) return;
    if (!document.hidden) await fn();
    setTimeout(tick, interval);
  };
  void tick();
}

if (!authorization) {
  stop("Open this page from the QR code or link shown in Terax.");
} else {
  applyFont();
  void refreshList().then(() => {
    loop(refreshScreen, SCREEN_INTERVAL_MS);
    setTimeout(() => loop(refreshList, LIST_INTERVAL_MS), LIST_INTERVAL_MS);
  });
}
