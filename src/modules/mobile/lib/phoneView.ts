export type PhoneChoice = { n: number; label: string };

export type PhoneChoices = { options: PhoneChoice[]; selected: number | null };

const SIDE_BORDER = /^(\s*)[│┃║]\s?(.*?)\s*[│┃║]$/;
const LEFT_BAR = /^(\s*)[▌▎┃]\s?/;
const RULE = /^[\s─━═╌╍┄┅┈┉╭╮╰╯┌┐└┘├┤┬┴┼╔╗╚╝]+$/;
const INNER_GAP = /(\S) {4,}(?=\S)/g;
const OPTION = /^\s*([❯›>▶➜→●◉•])?\s*(\d{1,2})[.)]\s+(\S.*?)\s*(?:[│┃║])?$/;
const MAX_LABEL = 80;
const CHOICE_WINDOW = 40;
const MAX_TRAILING_LINES = 10;

function stripBorders(line: string): string {
  const boxed = SIDE_BORDER.exec(line);
  if (boxed) return `${boxed[1]}${boxed[2]}`;
  return line.replace(LEFT_BAR, "$1");
}

/** Readable narrow-screen text: TUI box borders and alignment padding only make sense at the desktop width. */
export function reflowForPhone(text: string): string {
  const out: string[] = [];
  let blanks = 0;
  for (const raw of text.split("\n")) {
    const line = stripBorders(raw.trimEnd()).trimEnd();
    if (line === "") {
      blanks += 1;
      if (blanks === 1) out.push("");
      continue;
    }
    blanks = 0;
    if (RULE.test(line)) {
      out.push(line.length > 16 ? "─".repeat(16) : line.trim());
      continue;
    }
    out.push(line.replace(INNER_GAP, "$1  "));
  }
  return out.join("\n");
}

/**
 * The interactive menu an agent is waiting on, if any. Only a numbered list
 * with exactly one cursor marker near the bottom counts, so plain numbered
 * output never turns into tap targets.
 */
export function detectChoices(text: string): PhoneChoices | null {
  const lines = text.trimEnd().split("\n").slice(-CHOICE_WINDOW);
  let options: PhoneChoice[] = [];
  let selected: number | null = null;
  let markers = 0;
  let lastIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const match = OPTION.exec(stripBorders(lines[i]));
    if (!match) continue;
    const n = Number(match[2]);
    if (n === 1) {
      options = [];
      selected = null;
      markers = 0;
    } else if (n !== options.length + 1) {
      continue;
    }
    if (match[1]) {
      markers += 1;
      selected = n;
    }
    const label = match[3];
    options.push({
      n,
      label:
        label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label,
    });
    lastIndex = i;
  }
  if (options.length < 2 || options.length > 9 || markers !== 1) return null;
  if (lines.length - 1 - lastIndex > MAX_TRAILING_LINES) return null;
  return { options, selected };
}
