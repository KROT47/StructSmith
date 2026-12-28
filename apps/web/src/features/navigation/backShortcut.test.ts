import { expect, test } from "bun:test";
import {
  type DeleteKeyEvent,
  deletableDiagramSelection,
  isDiagramDeleteKey,
  shouldGoBackOnKey,
  shouldGoForwardOnKey,
} from "./backShortcut";

const press = (key: string, extra: Omit<DeleteKeyEvent, "key"> = {}) => ({ key, ...extra });
const empty: { selected?: boolean; deletable?: boolean }[] = [];
const selected = [{ selected: true }];

test("only selected deletable elements and relationships are removed", () => {
  const element = { selected: true };
  const boundary = { selected: true, deletable: false };
  const idle = { selected: false };

  expect(deletableDiagramSelection([boundary, element, idle], [boundary])).toEqual({
    nodes: [element],
    edges: [],
  });
});

test("Delete and the primary modifier with Backspace remove the selection", () => {
  expect(isDiagramDeleteKey(press("Delete"), false)).toBe(true);
  expect(isDiagramDeleteKey(press("Backspace", { metaKey: true }), true)).toBe(true);
  expect(isDiagramDeleteKey(press("Backspace", { ctrlKey: true }), true)).toBe(true);
  expect(isDiagramDeleteKey(press("Backspace"), false)).toBe(false);
  expect(isDiagramDeleteKey(press("Backspace", { metaKey: true, repeat: true }), true)).toBe(false);
  expect(isDiagramDeleteKey(press("Delete", { repeat: true }), false)).toBe(false);
  expect(isDiagramDeleteKey(press("Backspace", { metaKey: true, shiftKey: true }), true)).toBe(
    false,
  );
});

test("plain Backspace always goes back, Delete only with nothing to remove", () => {
  expect(shouldGoBackOnKey(press("Backspace"), selected, selected)).toBe(true);
  expect(shouldGoBackOnKey(press("Delete"), empty, empty)).toBe(true);
  expect(shouldGoBackOnKey(press("Delete"), empty, selected)).toBe(false);
  expect(shouldGoBackOnKey(press("Backspace", { metaKey: true }), empty, empty)).toBe(false);
  expect(shouldGoBackOnKey(press("Backspace", { repeat: true }), empty, empty)).toBe(false);
  expect(shouldGoBackOnKey(press("Enter"), empty, empty)).toBe(false);
});

test("Shift+Backspace goes forward", () => {
  expect(shouldGoForwardOnKey(press("Backspace", { shiftKey: true }))).toBe(true);
  expect(shouldGoForwardOnKey(press("Backspace"))).toBe(false);
  expect(shouldGoForwardOnKey(press("Delete", { shiftKey: true }))).toBe(false);
  expect(shouldGoForwardOnKey(press("Backspace", { shiftKey: true, repeat: true }))).toBe(false);
  expect(shouldGoForwardOnKey(press("Backspace", { shiftKey: true, metaKey: true }))).toBe(false);
});
