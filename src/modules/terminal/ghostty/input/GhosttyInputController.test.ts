import type { GhosttyTerminalModelApi } from "@/modules/terminal/ghostty/GhosttyTerminalModel";
import { readFile } from "node:fs/promises";
import { Key, Mods } from "@terax/ghostty-core";
import { TeraxGhostty } from "@terax/ghostty-core/adapted";
import { describe, expect, it, vi } from "vitest";
import {
  GhosttyInputController,
  terminalMouseModifiers,
} from "./GhosttyInputController";

describe("terminalMouseModifiers", () => {
  it("encodes xterm Shift, Alt, and Control bits", () => {
    expect(
      terminalMouseModifiers({ shiftKey: true, altKey: true, ctrlKey: true }),
    ).toBe(28);
  });

  it("does not confuse the macOS Command modifier with Alt", () => {
    const commandOnly = {
      shiftKey: false,
      altKey: false,
      ctrlKey: false,
      metaKey: true,
    };
    expect(terminalMouseModifiers(commandOnly)).toBe(0);
  });
});

describe("GhosttyInputController", () => {
  it.each([false, true])(
    "routes macOS Option arrows tagged 229 (alternate: %s)",
    (alternateScreen) => {
      const input = new FakeTextArea();
      const onData = vi.fn();
      const base = inputModel();
      const encodeKey = vi.fn<GhosttyTerminalModelApi["encodeKey"]>((event) =>
        new TextEncoder().encode(
          event.key === Key.LEFT ? "\x1b[1;3D" : "\x1b[1;3C",
        ),
      );
      const controller = new GhosttyInputController({
        model: {
          ...base,
          modes: () => ({ ...base.modes(), alternateScreen }),
          encodeKey,
        },
        input: input as unknown as HTMLTextAreaElement,
        pointerTarget: new FakeElement() as unknown as HTMLElement,
        cellSize: () => ({ width: 10, height: 20 }),
        isMac: true,
        onCopy: () => false,
        onData,
      });
      try {
        for (const [key, sequence, encodedKey, alternateSequence] of [
          ["ArrowLeft", "\x1bb", Key.LEFT, "\x1b[1;3D"],
          ["ArrowRight", "\x1bf", Key.RIGHT, "\x1b[1;3C"],
        ] as const) {
          const event = keyboardEvent({
            key,
            code: key,
            altKey: true,
            keyCode: 229,
          });
          input.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
          expect(new TextDecoder().decode(onData.mock.lastCall?.[0])).toBe(
            alternateScreen ? alternateSequence : sequence,
          );
          if (alternateScreen)
            expect(encodeKey).toHaveBeenLastCalledWith(
              expect.objectContaining({ key: encodedKey, mods: Mods.ALT }),
            );
        }
        expect(encodeKey).toHaveBeenCalledTimes(alternateScreen ? 2 : 0);
        onData.mockClear();
        // The primary screen maps Process-tagged Option arrows to readline.
        for (const values of [
          { key: "a", code: "KeyA" },
          ...(alternateScreen ? [{ key: "Process", code: "ArrowLeft" }] : []),
          { key: "ArrowLeft", code: "ArrowLeft", isComposing: true },
        ])
          input.dispatchEvent(
            keyboardEvent({ ...values, altKey: true, keyCode: 229 }),
          );
        input.dispatchEvent(new Event("compositionstart"));
        input.dispatchEvent(
          keyboardEvent({
            key: "ArrowLeft",
            code: "ArrowLeft",
            altKey: true,
            keyCode: 229,
          }),
        );
        expect(onData).not.toHaveBeenCalled();
      } finally {
        controller.dispose();
      }
    },
  );

  it.each(["ghostty-vt.wasm", "ghostty-vt-scalar.wasm"])(
    "encodes both Option-arrow directions with the shipped core (%s)",
    async (artifact) => {
      const bytes = await readFile(
        new URL(
          `../../../../../packages/ghostty-core/adapted/${artifact}`,
          import.meta.url,
        ),
      );
      const core = await TeraxGhostty.loadBytes(Uint8Array.from(bytes).buffer);
      const terminal = core.createTerminal(80, 24);
      const input = new FakeTextArea();
      const onData = vi.fn();
      const controller = new GhosttyInputController({
        model: {
          ...inputModel(),
          modes: () => terminal.modes(),
          encodeKey: (event) => terminal.encodeKey(event),
        },
        input: input as unknown as HTMLTextAreaElement,
        pointerTarget: new FakeElement() as unknown as HTMLElement,
        cellSize: () => ({ width: 10, height: 20 }),
        isMac: true,
        onCopy: () => false,
        onData,
      });
      try {
        for (const alternateScreen of [false, true]) {
          terminal.write(
            new TextEncoder().encode(
              alternateScreen ? "\x1b[?1049h" : "\x1b[?1049l",
            ),
          );
          for (const [mode, eventType] of [
            [0, ""],
            [1, ""],
            [11, ":1"],
            [31, ":1"],
          ] as const) {
            terminal.write(new TextEncoder().encode(`\x1b[=${mode}u`));
            for (const [key, normal, suffix] of [
              ["ArrowLeft", "\x1bb", "D"],
              ["ArrowRight", "\x1bf", "C"],
            ]) {
              onData.mockClear();
              const event = keyboardEvent({
                key,
                code: key,
                altKey: true,
                keyCode: 229,
              });
              input.dispatchEvent(event);
              expect(event.defaultPrevented).toBe(true);
              expect(onData).toHaveBeenCalledOnce();
              expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe(
                alternateScreen ? `\x1b[1;3${eventType}${suffix}` : normal,
              );
            }
          }
        }
      } finally {
        controller.dispose();
        terminal.dispose();
      }
    },
  );

  it.each([
    { isMac: false },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: false },
    { key: "ArrowUp", code: "ArrowUp" },
    { key: "Dead" },
    { key: "Process" },
    { isComposing: true },
  ])("retains the 229 guard for %j", ({ isMac = true, ...values }) => {
    const input = new FakeTextArea();
    const onData = vi.fn();
    const encodeKey = vi.fn(() => Uint8Array.of(27, 91, 68));
    const base = inputModel();
    // The alternate screen bypasses the fork's primary-screen readline mapping.
    const controller = new GhosttyInputController({
      model: {
        ...base,
        modes: () => ({ ...base.modes(), alternateScreen: true }),
        encodeKey,
      },
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      isMac,
      onCopy: () => false,
      onData,
    });
    try {
      const event = keyboardEvent({
        key: "ArrowLeft",
        code: "ArrowLeft",
        altKey: true,
        keyCode: 229,
        ...values,
      });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(onData).not.toHaveBeenCalled();
      expect(encodeKey).not.toHaveBeenCalled();
    } finally {
      controller.dispose();
    }
  });

  it.each(["ghostty-vt.wasm", "ghostty-vt-scalar.wasm"])(
    "leaves macOS Command shortcuts to the application in legacy and Kitty modes (%s)",
    async (artifact) => {
      const bytes = await readFile(
        new URL(
          `../../../../../packages/ghostty-core/adapted/${artifact}`,
          import.meta.url,
        ),
      );
      const core = await TeraxGhostty.loadBytes(Uint8Array.from(bytes).buffer);
      const terminal = core.createTerminal(80, 24);
      const input = new FakeTextArea();
      const onData = vi.fn();
      const encodeKey = vi.fn<GhosttyTerminalModelApi["encodeKey"]>((event) =>
        terminal.encodeKey(event),
      );
      const controller = new GhosttyInputController({
        model: { ...inputModel(), encodeKey },
        input: input as unknown as HTMLTextAreaElement,
        pointerTarget: new FakeElement() as unknown as HTMLElement,
        cellSize: () => ({ width: 10, height: 20 }),
        isMac: true,
        onCopy: () => false,
        onData,
      });
      try {
        for (const mode of [0, 1, 11, 31]) {
          terminal.write(new TextEncoder().encode(`\x1b[=${mode}u`));
          for (const values of [
            { key: "q", code: "KeyQ" },
            { key: "h", code: "KeyH" },
            { key: "m", code: "KeyM" },
            { key: "h", code: "KeyH", altKey: true },
            { key: "c", code: "KeyC" },
          ]) {
            for (const type of ["keydown", "keyup"]) {
              const event = keyboardEvent({ ...values, metaKey: true }, type);
              const stopPropagation = vi.spyOn(event, "stopPropagation");
              input.dispatchEvent(event);
              expect(event.defaultPrevented).toBe(false);
              expect(stopPropagation).not.toHaveBeenCalled();
            }
          }
        }
        expect(encodeKey).not.toHaveBeenCalled();
        expect(onData).not.toHaveBeenCalled();
      } finally {
        controller.dispose();
        terminal.dispose();
      }
    },
  );

  it("preserves explicit macOS editing shortcuts and non-macOS Super encoding", () => {
    for (const isMac of [true, false]) {
      const input = new FakeTextArea();
      const onData = vi.fn();
      const onCopy = vi.fn(() => true);
      const encodeKey = vi.fn(() => new Uint8Array([27, 113]));
      const controller = new GhosttyInputController({
        model: { ...inputModel(), encodeKey },
        input: input as unknown as HTMLTextAreaElement,
        pointerTarget: new FakeElement() as unknown as HTMLElement,
        cellSize: () => ({ width: 10, height: 20 }),
        isMac,
        onCopy,
        onData,
      });
      try {
        if (isMac) {
          const copy = keyboardEvent({ key: "c", code: "KeyC", metaKey: true });
          input.dispatchEvent(copy);
          expect(copy.defaultPrevented).toBe(true);
          expect(onCopy).toHaveBeenCalledOnce();
          expect(onData).not.toHaveBeenCalled();
          for (const [key, sequence] of [
            ["ArrowLeft", "\x01"],
            ["ArrowRight", "\x05"],
            ["Backspace", "\x15"],
          ]) {
            const event = keyboardEvent({ key, code: key, metaKey: true });
            input.dispatchEvent(event);
            expect(event.defaultPrevented).toBe(true);
            expect(new TextDecoder().decode(onData.mock.lastCall?.[0])).toBe(
              sequence,
            );
          }
          expect(encodeKey).not.toHaveBeenCalled();
        } else {
          const event = keyboardEvent({
            key: "q",
            code: "KeyQ",
            metaKey: true,
          });
          input.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
          expect(encodeKey).toHaveBeenCalledOnce();
          expect(onData).toHaveBeenCalledWith(new Uint8Array([27, 113]));
        }
      } finally {
        controller.dispose();
      }
    }
  });

  it.each(["ghostty-vt.wasm", "ghostty-vt-scalar.wasm"])(
    "preserves Control through Fish's Kitty keyboard mode (%s)",
    async (artifact) => {
      const bytes = await readFile(
        new URL(
          `../../../../../packages/ghostty-core/adapted/${artifact}`,
          import.meta.url,
        ),
      );
      const core = await TeraxGhostty.loadBytes(Uint8Array.from(bytes).buffer);
      const terminal = core.createTerminal(80, 24);
      const input = new FakeTextArea();
      const onData = vi.fn();
      const controller = new GhosttyInputController({
        model: {
          ...inputModel(),
          encodeKey: (event) => terminal.encodeKey(event),
        },
        input: input as unknown as HTMLTextAreaElement,
        pointerTarget: new FakeElement() as unknown as HTMLElement,
        cellSize: () => ({ width: 10, height: 20 }),
        isMac: true,
        onCopy: () => false,
        onData,
      });
      try {
        terminal.write(new TextEncoder().encode("\x1b[>1u"));
        input.dispatchEvent(
          keyboardEvent({ key: "c", code: "KeyC", ctrlKey: true }),
        );
        expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe(
          "\x1b[99;5u",
        );
        terminal.write(new TextEncoder().encode("\x1b[<u"));
        input.dispatchEvent(
          keyboardEvent({ key: "c", code: "KeyC", ctrlKey: true }),
        );
        expect(onData.mock.calls[1][0]).toEqual(new Uint8Array([3]));
        terminal.write(new TextEncoder().encode("\x1b[>11u"));
        input.dispatchEvent(keyboardEvent({ key: "x", code: "KeyX" }));
        input.dispatchEvent(
          Object.assign(new Event("keyup", { cancelable: true }), {
            key: "x",
            code: "KeyX",
            ctrlKey: false,
            altKey: false,
            metaKey: false,
            shiftKey: false,
            getModifierState: () => false,
          }),
        );
        expect(new TextDecoder().decode(onData.mock.calls[2][0])).toBe(
          "\x1b[120u",
        );
        expect(new TextDecoder().decode(onData.mock.calls[3][0])).toBe(
          "\x1b[120;1:3u",
        );
      } finally {
        controller.dispose();
        terminal.dispose();
      }
    },
  );

  it("routes prompt paste to the command editor without also sending PTY bytes", () => {
    const model = inputModel();
    const onData = vi.fn();
    const onPaste = vi.fn(() => true);
    const controller = new GhosttyInputController({
      model,
      input: new FakeTextArea() as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      isMac: true,
      onCopy: () => false,
      onData,
      onPaste,
    });
    controller.paste("echo text");
    expect(onPaste).toHaveBeenCalledWith("echo text");
    expect(onData).not.toHaveBeenCalled();
    onPaste.mockReturnValue(false);
    controller.paste("process input");
    expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe(
      "process input",
    );
    controller.dispose();
  });

  it("routes keys and composed text back to the prompt after a native menu", () => {
    const input = new FakeTextArea();
    const onKeyDown = vi.fn(() => true);
    const onText = vi.fn(() => true);
    const onData = vi.fn();
    const controller = new GhosttyInputController({
      model: inputModel(),
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      isMac: true,
      onCopy: () => false,
      onKeyDown,
      onText,
      onData,
    });
    const interrupt = keyboardEvent({ key: "c", code: "KeyC", ctrlKey: true });
    input.dispatchEvent(interrupt);
    expect(onKeyDown).toHaveBeenCalledWith(interrupt);
    expect(interrupt.defaultPrevented).toBe(true);
    onKeyDown.mockReturnValue(false);
    input.dispatchEvent(keyboardEvent({ key: "x", code: "KeyX" }));
    expect(onText).toHaveBeenCalledWith("x");
    input.dispatchEvent(
      Object.assign(new Event("compositionend"), { data: "あ" }),
    );
    input.dispatchEvent(
      Object.assign(new Event("beforeinput", { cancelable: true }), {
        inputType: "insertText",
        data: "あ",
        isComposing: false,
      }),
    );
    expect(onText.mock.calls).toEqual([["x"], ["あ"]]);
    expect(onData).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("delivers Ctrl+C to the terminal and leaves unencoded shortcuts unconsumed", () => {
    const input = new FakeTextArea();
    const onData = vi.fn();
    const encodeKey = vi.fn(() => new Uint8Array([3]));
    const controller = new GhosttyInputController({
      model: { ...inputModel(), encodeKey },
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      isMac: true,
      onCopy: () => true,
      onData,
    });
    const interrupt = keyboardEvent({ key: "c", code: "KeyC", ctrlKey: true });
    input.dispatchEvent(interrupt);
    expect(interrupt.defaultPrevented).toBe(true);
    expect(onData).toHaveBeenCalledWith(new Uint8Array([3]));
    encodeKey.mockReturnValue(new Uint8Array(0));
    const shortcut = keyboardEvent({ key: "p", code: "KeyP", metaKey: true });
    input.dispatchEvent(shortcut);
    expect(shortcut.defaultPrevented).toBe(false);
    const handled = keyboardEvent({ key: "c", code: "KeyC", ctrlKey: true });
    handled.preventDefault();
    input.dispatchEvent(handled);
    expect(onData).toHaveBeenCalledOnce();
    controller.dispose();
  });

  it("commits IME text once and leaves dead-key composition to the webview", () => {
    const input = new FakeTextArea();
    const onData = vi.fn();
    const model = inputModel();
    const encodeKey = vi.fn(() => new Uint8Array(0));
    const controller = new GhosttyInputController({
      model: { ...model, encodeKey },
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      onData,
      onCopy: () => false,
      isMac: false,
    });
    input.dispatchEvent(keyboardEvent({ key: "Dead", code: "Quote" }));
    expect(encodeKey).not.toHaveBeenCalled();
    input.dispatchEvent(new Event("compositionstart"));
    input.dispatchEvent(
      keyboardEvent({ key: "a", code: "KeyA", isComposing: true }),
    );
    input.dispatchEvent(
      Object.assign(new Event("beforeinput"), {
        inputType: "insertCompositionText",
        data: "あ",
        isComposing: true,
      }),
    );
    expect(onData).not.toHaveBeenCalled();
    input.dispatchEvent(
      Object.assign(new Event("compositionend"), { data: "あ" }),
    );
    input.dispatchEvent(
      Object.assign(new Event("beforeinput", { cancelable: true }), {
        inputType: "insertText",
        data: "あ",
        isComposing: false,
      }),
    );
    expect(onData).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe("あ");
    controller.dispose();
  });

  it("encodes AltGr characters and keeps a duplicate beforeinput from typing twice", () => {
    const input = new FakeTextArea();
    const onData = vi.fn();
    const controller = new GhosttyInputController({
      model: inputModel(),
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      onData,
      onCopy: () => false,
      isMac: false,
    });
    input.dispatchEvent(
      keyboardEvent({
        key: "@",
        code: "KeyQ",
        altKey: true,
        ctrlKey: true,
        getModifierState: (key) => key === "AltGraph",
      }),
    );
    input.dispatchEvent(
      Object.assign(new Event("beforeinput", { cancelable: true }), {
        inputType: "insertText",
        data: "@",
        isComposing: false,
      }),
    );
    expect(onData).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe("@");
    controller.dispose();
  });

  it("does not deliver a late clipboard result after the input owner is disposed", () => {
    const model = inputModel();
    const modes = vi.fn(model.modes);
    const onData = vi.fn();
    const input = new FakeTextArea();
    const controller = new GhosttyInputController({
      model: { ...model, modes },
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      onData,
      onCopy: () => false,
      isMac: false,
    });
    controller.dispose();
    controller.paste("late clipboard");
    input.dispatchEvent(keyboardEvent({ key: "x", code: "KeyX" }));
    expect(onData).not.toHaveBeenCalled();
    expect(modes).not.toHaveBeenCalled();
  });
  it("emits macOS Option-produced Unicode as text by default", () => {
    const input = new FakeTextArea();
    const pointerTarget = new FakeElement();
    const onData = vi.fn();
    const controller = new GhosttyInputController({
      model: inputModel(),
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: pointerTarget as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      onData,
      onCopy: () => false,
      isMac: true,
    });

    input.dispatchEvent(
      keyboardEvent({
        key: "å",
        code: "KeyA",
        altKey: true,
      }),
    );

    expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe("å");
    controller.dispose();
  });

  it("deduplicates identical mouse-motion reports within a cell", () => {
    const input = new FakeTextArea();
    const pointerTarget = new FakeElement();
    const onData = vi.fn();
    const controller = new GhosttyInputController({
      model: inputModel((mode) => mode === 1003 || mode === 1006),
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: pointerTarget as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      onData,
      onCopy: () => false,
      isMac: false,
    });

    for (let index = 0; index < 2; index += 1) {
      pointerTarget.dispatchEvent(
        mouseEvent("mousemove", {
          clientX: 15,
          clientY: 25,
        }),
      );
    }

    expect(onData).toHaveBeenCalledOnce();
    expect(new TextDecoder().decode(onData.mock.calls[0][0])).toBe(
      "\x1b[<32;2;2M",
    );
    controller.dispose();
  });

  it.each([
    [true, true, 3],
    [true, false, 0],
    [false, true, 0],
  ])(
    "maps wheel to arrows (alt-screen %s, mode 1007 %s)",
    (alt, altScroll, expected) => {
      const pointerTarget = new FakeElement();
      const onData = vi.fn();
      const scrollBy = vi.fn(() => false);
      const base = inputModel((mode) => mode === 1007 && altScroll);
      const controller = new GhosttyInputController({
        model: {
          ...base,
          modes: () => ({
            ...base.modes(),
            alternateScreen: alt,
            mouseTracking: false,
          }),
          scrollBy,
          encodeKey: () => new Uint8Array([0x1b, 0x5b, 0x41]),
        },
        input: new FakeTextArea() as unknown as HTMLTextAreaElement,
        pointerTarget: pointerTarget as unknown as HTMLElement,
        cellSize: () => ({ width: 10, height: 20 }),
        onData,
        onCopy: () => false,
        isMac: false,
      });

      pointerTarget.dispatchEvent(
        Object.assign(new Event("wheel", { cancelable: true }), {
          deltaY: -60,
          deltaMode: 0,
          shiftKey: false,
        }),
      );

      if (expected === 0) {
        expect(onData).not.toHaveBeenCalled();
      } else {
        expect(onData).toHaveBeenCalledOnce();
        expect(onData.mock.calls[0][0]).toHaveLength(3 * expected);
      }
      expect(scrollBy).not.toHaveBeenCalled();
      controller.dispose();
    },
  );
});

describe("GhosttyInputController Option handling", () => {
  function setup(mode: "off" | "left" | "both") {
    const input = new FakeTextArea();
    const onData = vi.fn();
    const encodeKey = vi.fn(() => new Uint8Array(0));
    const controller = new GhosttyInputController({
      model: { ...inputModel(), encodeKey },
      input: input as unknown as HTMLTextAreaElement,
      pointerTarget: new FakeElement() as unknown as HTMLElement,
      cellSize: () => ({ width: 10, height: 20 }),
      isMac: true,
      optionAsMeta: () => mode,
      onCopy: () => false,
      onData,
    });
    const sent = () =>
      onData.mock.calls.map((c) => new TextDecoder().decode(c[0]));
    const press = (code: string) =>
      input.dispatchEvent(
        keyboardEvent({ key: "Alt", code, altKey: true }, "keydown"),
      );
    return { input, controller, sent, press };
  }
  const optionB = { key: "∫", code: "KeyB", altKey: true };
  const optionF = { key: "ƒ", code: "KeyF", altKey: true };
  const optionD = { key: "∂", code: "KeyD", altKey: true };

  it.each([
    ["left", "AltLeft", ["\x1bb", "\x1bf", "\x1bd"]],
    ["both", "AltLeft", ["\x1bb", "\x1bf", "\x1bd"]],
    ["both", "AltRight", ["\x1bb", "\x1bf", "\x1bd"]],
    ["off", "AltLeft", ["∫", "ƒ", "∂"]],
  ] as const)("Option+B/F/D in %s mode with %s", (mode, alt, expected) => {
    const { input, controller, sent, press } = setup(mode);
    press(alt);
    for (const e of [optionB, optionF, optionD])
      input.dispatchEvent(keyboardEvent(e));
    expect(sent()).toEqual([...expected]);
    controller.dispose();
  });

  it("types the character with the right Option in left mode", () => {
    const { input, controller, sent, press } = setup("left");
    press("AltRight");
    input.dispatchEvent(keyboardEvent({ ...optionB }));
    expect(sent()).toEqual(["∫"]);
    controller.dispose();
  });

  it("handles word navigation sent with keyCode 229", () => {
    const { input, controller, sent } = setup("off");
    const event = keyboardEvent({
      key: "ArrowLeft",
      code: "ArrowLeft",
      altKey: true,
      keyCode: 229,
    });
    input.dispatchEvent(event);
    expect(sent()).toEqual(["\x1bb"]);
    expect(event.defaultPrevented).toBe(true);
    controller.dispose();
  });

  it.each([
    ["left", "AltLeft", "\x1bu"],
    ["both", "AltRight", "\x1bu"],
    ["off", "AltLeft", ""],
  ] as const)("Dead key Option+U in %s mode with %s", (mode, alt, expected) => {
    const { input, controller, sent, press } = setup(mode);
    press(alt);
    const event = keyboardEvent({
      key: "Dead",
      code: "KeyU",
      altKey: true,
    });
    input.dispatchEvent(event);
    expect(sent()).toEqual(expected ? [expected] : []);
    expect(event.defaultPrevented).toBe(expected !== "");
    controller.dispose();
  });

  it("does not treat right Option dead keys as Meta in left mode", () => {
    const { input, controller, sent, press } = setup("left");
    press("AltRight");
    input.dispatchEvent(
      keyboardEvent({ key: "Dead", code: "KeyU", altKey: true }),
    );
    expect(sent()).toEqual([]);
    controller.dispose();
  });

  it("resets the left Option state on blur", () => {
    const { input, controller, sent, press } = setup("left");
    press("AltLeft");
    input.dispatchEvent(new Event("blur"));
    press("AltRight");
    input.dispatchEvent(keyboardEvent({ ...optionB }));
    expect(sent()).toEqual(["∫"]);
    controller.dispose();
  });

  it("maps Option+Backspace with keyCode 229 to ctrl-w", () => {
    const { input, controller, sent } = setup("off");
    input.dispatchEvent(
      keyboardEvent({
        key: "Backspace",
        code: "Backspace",
        altKey: true,
        keyCode: 229,
      }),
    );
    expect(sent()).toEqual(["\x17"]);
    controller.dispose();
  });

  it("maps key Process with ArrowRight to word forward", () => {
    const { input, controller, sent } = setup("off");
    input.dispatchEvent(
      keyboardEvent({
        key: "Process",
        code: "ArrowRight",
        altKey: true,
        keyCode: 229,
      }),
    );
    expect(sent()).toEqual(["\x1bf"]);
    controller.dispose();
  });

  it("sends an uppercase Meta letter for Shift+Option+B", () => {
    const { input, controller, sent, press } = setup("both");
    press("AltLeft");
    input.dispatchEvent(
      keyboardEvent({ key: "ı", code: "KeyB", altKey: true, shiftKey: true }),
    );
    expect(sent()).toEqual(["\x1bB"]);
    controller.dispose();
  });

  it("ignores Option keys during IME composition", () => {
    const { input, controller, sent } = setup("both");
    input.dispatchEvent(
      keyboardEvent({
        key: "ArrowLeft",
        code: "ArrowLeft",
        altKey: true,
        keyCode: 229,
        isComposing: true,
      }),
    );
    input.dispatchEvent(new Event("compositionstart"));
    input.dispatchEvent(keyboardEvent({ ...optionB }));
    expect(sent()).toEqual([]);
    expect(controller.isComposing()).toBe(true);
    controller.dispose();
  });
});

function inputModel(
  mode: (value: number) => boolean = () => false,
): GhosttyTerminalModelApi {
  return {
    cols: 80,
    rows: 24,
    modes: () => ({
      alternateScreen: false,
      bracketedPaste: false,
      focusReporting: false,
      mouseTracking: true,
      synchronizedOutput: false,
    }),
    mode,
    scrollToBottom: () => false,
    scrollPosition: () => ({ offset: 0, history: 0 }),
    scrollBy: () => false,
    encodeKey: () => new Uint8Array(0),
  } as unknown as GhosttyTerminalModelApi;
}

class FakeElement extends EventTarget {
  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 800,
      bottom: 480,
      width: 800,
      height: 480,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

class FakeTextArea extends FakeElement {
  value = "";
}

function keyboardEvent(
  values: Partial<KeyboardEvent>,
  type = "keydown",
): KeyboardEvent {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    altKey: false,
    code: "",
    ctrlKey: false,
    getModifierState: () => false,
    isComposing: false,
    key: "",
    keyCode: 0,
    metaKey: false,
    repeat: false,
    shiftKey: false,
    ...values,
  }) as KeyboardEvent;
}

function mouseEvent(type: string, values: Partial<MouseEvent>): MouseEvent {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    altKey: false,
    button: 0,
    clientX: 0,
    clientY: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...values,
  }) as MouseEvent;
}
