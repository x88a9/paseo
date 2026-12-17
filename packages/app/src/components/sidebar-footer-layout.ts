/** The sidebar footer's icon line, in row order. */
export const SIDEBAR_FOOTER_ACTIONS = [
  "add-project",
  "usage",
  "hosts",
  "schedules",
  "archived",
  "help",
  "settings",
] as const;

/** Trio is a guest of the line while a host offers it; see `resolveSidebarFooterLayout`. */
export type SidebarFooterAction = (typeof SIDEBAR_FOOTER_ACTIONS)[number] | "trio";

/** Row order with Trio after Archived, so Help and Settings stay together at the end. */
const ROW_ORDER: readonly SidebarFooterAction[] = [
  "add-project",
  "usage",
  "hosts",
  "schedules",
  "archived",
  "trio",
  "help",
  "settings",
];

const WITHOUT_USAGE = SIDEBAR_FOOTER_ACTIONS.filter((action) => action !== "usage");

/**
 * The icon line's actions. While the sidebar Usage item is on it is the way to Usage, so the line
 * leaves its own Usage icon out instead of offering a second one right below it.
 */
export function sidebarFooterActions(input: {
  usageItemShown: boolean;
}): readonly SidebarFooterAction[] {
  return input.usageItemShown ? WITHOUT_USAGE : SIDEBAR_FOOTER_ACTIONS;
}

/** The order actions keep their place in a row too narrow for all of them. */
const KEEP_ORDER: readonly SidebarFooterAction[] = [
  "settings",
  "add-project",
  "hosts",
  "schedules",
  "archived",
  "usage",
  "help",
];

/** Measured widths land a hair under the exact sum of their parts. */
const MEASUREMENT_TOLERANCE = 0.5;

export interface SidebarFooterLayout {
  /** Actions drawn in the row, in row order. */
  inline: SidebarFooterAction[];
  /** Actions behind the overflow caret, in row order. Empty when everything fits. */
  overflow: SidebarFooterAction[];
}

/**
 * Splits the footer's actions between the row and the overflow menu. Buttons keep their full size;
 * when they don't all fit, the caret takes one slot and the actions that lose their place move
 * behind it, Help first and Settings last. Nothing is placed until the row has a measured width.
 *
 * Trio (`trioShown`) never displaces anything: a host reports Trio after the first paint, and its
 * arrival must not move an action behind the caret or add a caret. It takes a free slot, joins an
 * existing overflow menu, or, in a line that is exactly full, stays off the line; the Command
 * Center still finds it there.
 */
export function resolveSidebarFooterLayout(input: {
  rowWidth: number;
  controlSize: number;
  rowPadding: number;
  actions: readonly SidebarFooterAction[];
  trioShown?: boolean;
}): SidebarFooterLayout {
  const base = resolveBaseLayout(input);
  if (!input.trioShown || input.rowWidth <= 0) {
    return base;
  }
  if (base.overflow.length > 0) {
    return { inline: base.inline, overflow: inRowOrder([...base.overflow, "trio"]) };
  }
  if (footerSlots(input) > base.inline.length) {
    return { inline: inRowOrder([...base.inline, "trio"]), overflow: [] };
  }
  return base;
}

function inRowOrder(actions: SidebarFooterAction[]): SidebarFooterAction[] {
  return actions.sort((left, right) => ROW_ORDER.indexOf(left) - ROW_ORDER.indexOf(right));
}

function footerSlots(input: { rowWidth: number; controlSize: number; rowPadding: number }): number {
  return Math.floor(
    (input.rowWidth - input.rowPadding * 2 + MEASUREMENT_TOLERANCE) /
      Math.max(input.controlSize, 1),
  );
}

function resolveBaseLayout(input: {
  rowWidth: number;
  controlSize: number;
  rowPadding: number;
  actions: readonly SidebarFooterAction[];
}): SidebarFooterLayout {
  const { rowWidth, actions } = input;
  // An unmeasured row stays empty: any guess would paint a clipped row for a frame on a narrow
  // sidebar before the real width arrives.
  if (rowWidth <= 0) {
    return { inline: [], overflow: [] };
  }
  const slots = footerSlots(input);
  if (slots >= actions.length) {
    return { inline: [...actions], overflow: [] };
  }
  const inlineCount = Math.max(slots - 1, 0);
  const kept = new Set(
    KEEP_ORDER.filter((action) => actions.includes(action)).slice(0, inlineCount),
  );
  return {
    inline: actions.filter((action) => kept.has(action)),
    overflow: actions.filter((action) => !kept.has(action)),
  };
}
