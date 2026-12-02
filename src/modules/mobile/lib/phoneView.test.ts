import { describe, expect, it } from "vitest";
import { detectChoices, reflowForPhone } from "@/modules/mobile/lib/phoneView";

describe("reflowForPhone", () => {
  it("strips box borders, padding and long rules", () => {
    const text = [
      "╭────────────────────────────────────────╮",
      "│ Do you want to proceed?                │",
      "╰────────────────────────────────────────╯",
      "? for shortcuts                     ● high",
      "",
      "",
      "",
      "  indented    code",
    ].join("\n");
    expect(reflowForPhone(text)).toBe(
      [
        "────────────────",
        "Do you want to proceed?",
        "────────────────",
        "? for shortcuts  ● high",
        "",
        "  indented  code",
      ].join("\n"),
    );
  });

  it("drops a left quote bar but keeps ordinary pipes", () => {
    expect(reflowForPhone("▌ user prompt\na | b")).toBe("user prompt\na | b");
  });
});

describe("detectChoices", () => {
  it("reads a Claude permission prompt", () => {
    const text = [
      "Bash command",
      "  rm -rf build",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. Yes, and don't ask again for rm commands in this project",
      "  3. No, and tell Claude what to do differently (esc)",
      "",
    ].join("\n");
    expect(detectChoices(text)).toEqual({
      selected: 1,
      options: [
        { n: 1, label: "Yes" },
        {
          n: 2,
          label: "Yes, and don't ask again for rm commands in this project",
        },
        { n: 3, label: "No, and tell Claude what to do differently (esc)" },
      ],
    });
  });

  it("reads a boxed Codex menu with descriptions between options", () => {
    const text = [
      "│ Allow command?                     │",
      "│   1. Yes, proceed (y)              │",
      "│     runs once                      │",
      "│ › 2. Yes, and don't ask again (a)  │",
      "│   3. No (esc)                      │",
      "│ Press enter to confirm             │",
    ].join("\n");
    expect(detectChoices(text)).toEqual({
      selected: 2,
      options: [
        { n: 1, label: "Yes, proceed (y)" },
        { n: 2, label: "Yes, and don't ask again (a)" },
        { n: 3, label: "No (esc)" },
      ],
    });
  });

  it("ignores plain numbered output without a cursor", () => {
    expect(detectChoices("Plan:\n1. Build\n2. Test\n3. Ship\n$ ")).toBeNull();
  });

  it("ignores a menu that has scrolled away", () => {
    const menu = "❯ 1. Yes\n  2. No";
    const later = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    expect(detectChoices(`${menu}\n${later}`)).toBeNull();
  });

  it("uses the most recent menu", () => {
    const text = "❯ 1. Old\n  2. Older\nok\n  1. New\n❯ 2. Newer";
    expect(detectChoices(text)?.options.map((o) => o.label)).toEqual([
      "New",
      "Newer",
    ]);
  });
});
