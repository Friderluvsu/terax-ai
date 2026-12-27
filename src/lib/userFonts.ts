import { invoke } from "@tauri-apps/api/core";

type FaceInfo = { id: number; weight: number; italic: boolean };
type Resolved = { family: string; faces: FaceInfo[] };
type FontPlan = { named: Resolved | null; nerd: Resolved | null };

export type UserFontInfo = { family: string | null; nerd: string | null };

const MAX_FACES = 4;
const NONE: UserFontInfo = { family: null, nerd: null };

const infos = new Map<string, UserFontInfo>();
const pending = new Map<string, Promise<void>>();
const loadedFaces = new Set<number>();
const listeners = new Set<() => void>();
const versions = new Map<string, number>();

const familyOf = (pref: string) => pref.trim().toLowerCase();
const keyOf = (pref: string, weight: string) => `${familyOf(pref)}|${weight}`;

export function getUserFontsVersion(pref: string): number {
  return versions.get(familyOf(pref)) ?? 0;
}

export function subscribeUserFonts(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getUserFontInfo(pref: string): UserFontInfo {
  const prefix = `${pref.trim().toLowerCase()}|`;
  for (const [k, v] of infos) if (k.startsWith(prefix)) return v;
  return NONE;
}

export function pickFaces(faces: FaceInfo[], weights: number[]): FaceInfo[] {
  const picked = new Map<number, FaceInfo>();
  for (const italic of [false, true]) {
    const pool = faces.filter((f) => f.italic === italic);
    if (!pool.length) continue;
    for (const w of weights) {
      const best = pool.reduce((a, b) =>
        Math.abs(b.weight - w) < Math.abs(a.weight - w) ? b : a,
      );
      picked.set(best.id, best);
    }
  }
  return [...picked.values()].slice(0, MAX_FACES);
}

async function loadFamily(
  family: string,
  faces: FaceInfo[],
  weights: number[],
  loaded: { count: number },
): Promise<boolean> {
  const load = async (face: FaceInfo): Promise<boolean> => {
    if (loadedFaces.has(face.id)) return true;
    try {
      const bytes = await invoke<ArrayBuffer>("font_read", { id: face.id });
      const font = new FontFace(family, bytes, {
        weight: String(face.weight),
        style: face.italic ? "italic" : "normal",
      });
      await font.load();
      document.fonts.add(font);
      loadedFaces.add(face.id);
      loaded.count += 1;
      return true;
    } catch {
      return false; // keep the current stack
    }
  };
  const results = await Promise.all(pickFaces(faces, weights).map(load));
  return results.includes(true);
}

const plans = new Map<string, Promise<FontPlan>>();

/** Which installed fonts serve this setting; asked once per family. */
export function planUserFonts(pref: string): Promise<FontPlan> {
  const name = pref.trim().replace(/['"]/g, "");
  const known = plans.get(name);
  if (known) return known;
  const plan = invoke<FontPlan>("fonts_plan", {
    family: name && !name.includes(",") ? name : null,
  });
  plans.set(name, plan);
  plan.catch(() => plans.delete(name));
  return plan;
}

async function run(
  pref: string,
  weight: string,
  loaded: { count: number },
): Promise<void> {
  const name = pref.trim().replace(/['"]/g, "");
  const wanted = [400, 700];
  const w = Number.parseInt(weight, 10);
  if (Number.isFinite(w) && !wanted.includes(w)) wanted.push(w);
  const info: UserFontInfo = { family: null, nerd: null };

  const plan = await planUserFonts(pref);
  const load = async (font: Resolved | null, weights: number[]) =>
    font && (await loadFamily(font.family, font.faces, weights, loaded))
      ? font.family
      : null;
  const namedIsNerd = /nerd font/i.test(plan.named?.family ?? "");
  const loadNerd = () => load(plan.nerd, [400, 700]);
  const [named, fallback] = await Promise.all([
    load(plan.named, wanted),
    namedIsNerd ? null : loadNerd(),
  ]);
  const nerd = namedIsNerd ? (named ?? (await loadNerd())) : fallback;
  info.family = named ?? (name ? null : nerd);
  info.nerd = nerd;
  infos.set(keyOf(pref, weight), info);
}

export function ensureUserFonts(pref: string, weight = "400"): Promise<void> {
  const key = keyOf(pref, weight);
  const hit = pending.get(key);
  if (hit) return hit;
  const before = getUserFontInfo(pref);
  const loaded = { count: 0 };
  const p = run(pref, weight, loaded)
    .catch(() => {
      infos.set(key, NONE);
    })
    .then(() => {
      const after = getUserFontInfo(pref);
      if (
        loaded.count === 0 &&
        after.family === before.family &&
        after.nerd === before.nerd
      )
        return;
      const family = familyOf(pref);
      versions.set(family, (versions.get(family) ?? 0) + 1);
      for (const fn of listeners) fn();
    });
  pending.set(key, p);
  return p;
}
