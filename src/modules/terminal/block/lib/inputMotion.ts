import { usePreferencesStore } from "@/modules/settings/preferences";
import { waveMs } from "@/modules/terminal/ghostty/textMotionDiff";
import {
  type EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
  type Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  WidgetType,
} from "@codemirror/view";

/** Longer than the slowest wave plus the last character's rise. */
const SETTLE_MS = 600;
/** `cm-rise` in block.css. */
const RISE_MS = 170;
const PER_CHARACTER = 120;
const MAX_SINKING = 200;

const settled = StateEffect.define<null>();

/** Erased text, drawn over the place it left without taking part in layout. */
class SinkingText extends WidgetType {
  constructor(readonly text: string) {
    super();
  }

  eq(other: SinkingText): boolean {
    return other === this;
  }

  toDOM(): HTMLElement {
    const anchor = document.createElement("span");
    anchor.className = "cm-sink";
    anchor.setAttribute("aria-hidden", "true");
    const text = document.createElement("span");
    text.textContent = this.text;
    anchor.append(text);
    return anchor;
  }
}

function enabled(): boolean {
  return (
    usePreferencesStore.getState().terminalTextAnimation &&
    !matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** A character that starts to rise at `start`, wherever it is by `now`. */
function rise(start: number, now: number): Decoration {
  return Decoration.mark({
    class: "cm-rise",
    attributes: { style: `animation-delay:${Math.round(start - now)}ms` },
    start,
  });
}

function rising(from: number, text: string, now: number): Range<Decoration>[] {
  const characters = [...text];
  const wave = waveMs(characters.length);
  if (characters.length > PER_CHARACTER)
    return [
      Decoration.mark({ class: "cm-appear" }).range(from, from + text.length),
    ];
  const ranges: Range<Decoration>[] = [];
  let position = from;
  characters.forEach((character, index) => {
    const end = position + character.length;
    // Blanks keep their inline layout, where the line may wrap.
    if (character.trim() !== "")
      ranges.push(
        rise(now + (index / characters.length) * wave, now).range(
          position,
          end,
        ),
      );
    position = end;
  });
  return ranges;
}

export function inputMotionChanges(
  tr: Transaction,
  now: number,
): DecorationSet | null {
  if (!tr.docChanged) return null;
  const added: Range<Decoration>[] = [];
  tr.changes.iterChanges((fromA, toA, fromB, toB) => {
    const erased = tr.startState.doc.sliceString(fromA, toA);
    const inserted = tr.newDoc.sliceString(fromB, toB);
    // A replacement (completion, history) shows only what arrives.
    if (inserted) added.push(...rising(fromB, inserted, now));
    else if (erased.length <= MAX_SINKING && !erased.includes("\n"))
      added.push(
        Decoration.widget({ widget: new SinkingText(erased), side: 1 }).range(
          fromB,
        ),
      );
  });
  return Decoration.set(added, true);
}

/**
 * Decorations still in motion after a change. The editor redraws an edited line,
 * which restarts its animations, so each one is moved to where it was.
 */
export function continueMotion(
  current: DecorationSet,
  tr: Transaction,
  now: number,
): Range<Decoration>[] {
  const ranges: Range<Decoration>[] = [];
  const mapped = current.map(tr.changes);
  for (const cursor = mapped.iter(); cursor.value; cursor.next()) {
    const { value, from, to } = cursor;
    const start: number | undefined = value.spec.start;
    if (start === undefined) ranges.push(value.range(from, to));
    else if (now < start + RISE_MS)
      ranges.push(rise(start, now).range(from, to));
  }
  return ranges;
}

const motion = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(current, tr) {
    if (tr.effects.some((effect) => effect.is(settled))) return Decoration.none;
    if (!tr.docChanged) return current;
    const now = performance.now();
    const moving = Decoration.set(continueMotion(current, tr, now), true);
    const added = enabled() ? inputMotionChanges(tr, now) : null;
    if (!added) return moving;
    const ranges: Range<Decoration>[] = [];
    for (const cursor = added.iter(); cursor.value; cursor.next())
      ranges.push(cursor.value.range(cursor.from, cursor.to));
    return moving.update({ add: ranges, sort: true });
  },
  provide: (field) => EditorView.decorations.from(field),
});

const cleanup = ViewPlugin.define((view) => {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending = (state: EditorState) => state.field(motion).size > 0;
  return {
    update(update) {
      if (!update.docChanged || !pending(update.state)) return;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (pending(view.state)) view.dispatch({ effects: settled.of(null) });
      }, SETTLE_MS);
    },
    destroy() {
      if (timer !== null) clearTimeout(timer);
    },
  };
});

/** Typed text rises into the shell input and erased text sinks out of it. */
export function inputMotion(): Extension {
  return [motion, cleanup];
}
