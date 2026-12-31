/**
 * Self-contained multi-row tab wrapping for Dockview 8 + ExoskeletonShell.
 *
 * Horizontal group headers wrap overflowing tabs onto additional rows instead
 * of scrolling or hiding tabs inside Dockview's overflow drop-down, keeping a
 * readable title prefix and a finger-sized close button on every tab while
 * Dockview's own header ResizeObserver shrinks the panel content area to match.
 * Vertical edge strips (such as left-edge `speak` / `Exo-skeleton` and
 * `Settings`) remain untouched.
 */

export const DEFAULT_MIN_TAB_STRIP_WIDTH_PX = 140;

const STYLE_ATTR = "data-exo-tab-wrap";
const STACKED_ACTIONS_ATTR = "data-exo-tab-actions-stacked";
const HEADER_CLASS = "dv-tabs-and-actions-container";
const VERTICAL_HEADER_CLASS = "dv-groupview-header-vertical";
const TABS_LIST_CLASS = "dv-tabs-container";
const VERTICAL_TABS_LIST_CLASS = "dv-tabs-container-vertical";

const ACTION_SLOT_CLASSES = [
  "dv-pre-actions-container",
  "dv-left-actions-container",
  "dv-right-actions-container",
] as const;

export const TAB_WRAP_CSS = `
.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) {
  --exo-tab-row-height: var(--dv-tabs-and-actions-container-height, 35px);
  height: auto;
  min-height: var(--exo-tab-row-height);
  align-items: flex-start;
}

.exo-phone .dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) {
  --dv-tabs-and-actions-container-height: 36px;
  --exo-tab-row-height: 40px;
}

@media (pointer: coarse) {
  .dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) {
    --dv-tabs-and-actions-container-height: 36px;
    --exo-tab-row-height: 40px;
  }
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) > .dv-pre-actions-container,
.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) > .dv-left-actions-container,
.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) > .dv-right-actions-container,
.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) > .dv-void-container {
  height: var(--exo-tab-row-height);
  flex-shrink: 0;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) .header-btn {
  height: var(--exo-tab-row-height);
  min-height: var(--exo-tab-row-height);
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) > .dv-void-container {
  flex: 1 1 0px;
  min-width: 0;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical) > .dv-scrollable {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  height: auto;
  overflow: visible;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  > .dv-scrollable
  > .dv-scrollbar-horizontal {
  display: none;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical) {
  display: flex;
  flex-wrap: wrap;
  align-content: flex-start;
  width: 100%;
  height: auto;
  overflow: visible;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab {
  flex: 0 1 auto;
  height: var(--exo-tab-row-height);
  min-height: var(--exo-tab-row-height);
  min-width: min(100%, var(--exo-tab-min-width, 84px));
  max-width: 100%;
  padding: 0 2px 0 9px;
  box-sizing: border-box;
  box-shadow:
    inset -1px 0 0 var(--dv-color-gh-border-muted, rgba(255, 255, 255, 0.08)),
    inset 0 -1px 0 var(--dv-color-gh-border-muted, rgba(255, 255, 255, 0.08));
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container.dv-horizontal
  > .dv-tab:not(:first-child)::before {
  display: none;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab.dv-active-tab {
  box-shadow:
    inset -1px 0 0 var(--dv-color-gh-border-muted, rgba(255, 255, 255, 0.08)),
    inset 0 -2px 0 var(--tab-accent, var(--dv-paneview-active-outline-color, #58a6ff));
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab
  .dv-default-tab {
  min-width: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab
  .dv-default-tab:not(:has(.dv-default-tab-action)) {
  padding-right: 7px;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab
  .dv-default-tab
  .dv-default-tab-content {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-inline-end: 2px;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab
  .dv-default-tab
  .dv-default-tab-content::before {
  margin-right: 6px;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab
  .dv-default-tab
  .dv-default-tab-action {
  flex: 0 0 auto;
  visibility: inherit;
  min-width: 28px;
  min-height: 28px;
  padding: 6px;
  border-radius: 4px;
}

.exo-phone
  .dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
  .dv-tabs-container:not(.dv-tabs-container-vertical)
  > .dv-tab
  .dv-default-tab
  .dv-default-tab-action {
  min-width: 32px;
  min-height: 36px;
  padding: 8px;
}

@media (pointer: coarse) {
  .dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)
    .dv-tabs-container:not(.dv-tabs-container-vertical)
    > .dv-tab
    .dv-default-tab
    .dv-default-tab-action {
    min-width: 32px;
    min-height: 36px;
    padding: 8px;
  }
}

/* When a horizontal group becomes so narrow that inline header actions (+, ⤴, ⨯, ▤)
   would squeeze the tab column below a readable width, give the wrapped tabs the
   full header width and place the action bar right below them. */
.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)[data-exo-tab-actions-stacked="true"] {
  flex-wrap: wrap;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)[data-exo-tab-actions-stacked="true"]
  > .dv-scrollable {
  flex: 1 1 100%;
  width: 100%;
  order: 0;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)[data-exo-tab-actions-stacked="true"]
  > .dv-pre-actions-container,
.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)[data-exo-tab-actions-stacked="true"]
  > .dv-left-actions-container {
  order: 1;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)[data-exo-tab-actions-stacked="true"]
  > .dv-void-container {
  order: 2;
}

.dv-tabs-and-actions-container:not(.dv-groupview-header-vertical)[data-exo-tab-actions-stacked="true"]
  > .dv-right-actions-container {
  order: 3;
  margin-left: auto;
}
`;

export function shouldStackHeaderActions(
  headerWidth: number,
  actionsWidth: number,
  minTabStripWidth: number = DEFAULT_MIN_TAB_STRIP_WIDTH_PX,
): boolean {
  if (headerWidth <= 0 || actionsWidth <= 0) return false;
  return headerWidth - actionsWidth < minTabStripWidth;
}

export function measureHeaderActionsWidth(headerEl: HTMLElement): number {
  let total = 0;
  const children = headerEl.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i] as HTMLElement;
    for (const slotClass of ACTION_SLOT_CLASSES) {
      if (child.classList?.contains(slotClass)) {
        total += child.offsetWidth || 0;
        break;
      }
    }
  }
  return total;
}

export function syncHeaderWrapState(
  headerEl: HTMLElement,
  minTabStripWidth: number = DEFAULT_MIN_TAB_STRIP_WIDTH_PX,
): void {
  if (
    !headerEl.classList?.contains(HEADER_CLASS) ||
    headerEl.classList.contains(VERTICAL_HEADER_CLASS)
  ) {
    headerEl.removeAttribute(STACKED_ACTIONS_ATTR);
    return;
  }

  const tabsList = headerEl.querySelector(`.${TABS_LIST_CLASS}`) as HTMLElement | null;
  if (tabsList && !tabsList.classList.contains(VERTICAL_TABS_LIST_CLASS)) {
    if (tabsList.scrollLeft !== 0) tabsList.scrollLeft = 0;
    if (tabsList.scrollTop !== 0) tabsList.scrollTop = 0;
  }

  const headerWidth = headerEl.clientWidth || headerEl.offsetWidth || 0;
  const actionsWidth = measureHeaderActionsWidth(headerEl);
  const stack = shouldStackHeaderActions(headerWidth, actionsWidth, minTabStripWidth);
  if (stack) {
    if (headerEl.getAttribute(STACKED_ACTIONS_ATTR) !== "true") {
      headerEl.setAttribute(STACKED_ACTIONS_ATTR, "true");
    }
  } else if (headerEl.hasAttribute(STACKED_ACTIONS_ATTR)) {
    headerEl.removeAttribute(STACKED_ACTIONS_ATTR);
  }
}

export interface InstallTabWrapOptions {
  document?: Document;
  minTabStripWidth?: number;
}

interface ActiveController {
  refs: number;
  minTabStripWidth: number;
  syncAll: () => void;
  teardown: () => void;
}

const controllers = new WeakMap<Document, ActiveController>();

export function installTabWrap(options: InstallTabWrapOptions = {}): { dispose: () => void } {
  const doc = options.document ?? (typeof document !== "undefined" ? document : undefined);
  if (!doc) return { dispose() {} };

  const minTabStripWidth = options.minTabStripWidth ?? DEFAULT_MIN_TAB_STRIP_WIDTH_PX;

  let styleEl = doc.querySelector(`style[${STYLE_ATTR}="true"]`) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = doc.createElement("style") as HTMLStyleElement;
    styleEl.setAttribute(STYLE_ATTR, "true");
    styleEl.textContent = TAB_WRAP_CSS;
    (doc.head ?? doc.documentElement).appendChild(styleEl);
  }

  const existing = controllers.get(doc);
  if (existing) {
    existing.refs += 1;
    existing.minTabStripWidth = minTabStripWidth;
    existing.syncAll();
    let disposed = false;
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        existing.refs -= 1;
        if (existing.refs <= 0) {
          existing.teardown();
          controllers.delete(doc);
        }
      },
    };
  }

  const observedHeaders = new WeakSet<HTMLElement>();
  const resizeTargets = new Map<Element, HTMLElement>();

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver((entries) => {
          const dirty = new Set<HTMLElement>();
          for (const entry of entries) {
            const header = resizeTargets.get(entry.target);
            if (header) dirty.add(header);
          }
          for (const header of dirty) {
            syncHeaderWrapState(header, controller.minTabStripWidth);
          }
        })
      : null;

  const bindHeader = (header: HTMLElement) => {
    syncHeaderWrapState(header, controller.minTabStripWidth);
    if (observedHeaders.has(header) || !resizeObserver) return;
    observedHeaders.add(header);
    resizeTargets.set(header, header);
    resizeObserver.observe(header);
    const children = header.children;
    for (let i = 0; i < children.length; i++) {
      const child = children[i] as HTMLElement;
      for (const slotClass of ACTION_SLOT_CLASSES) {
        if (child.classList?.contains(slotClass)) {
          resizeTargets.set(child, header);
          resizeObserver.observe(child);
          break;
        }
      }
    }
  };

  const syncAll = () => {
    const headers = doc.querySelectorAll(`.${HEADER_CLASS}`);
    for (let i = 0; i < headers.length; i++) {
      bindHeader(headers[i] as HTMLElement);
    }
  };

  const mutationObserver =
    typeof MutationObserver !== "undefined" && doc.body
      ? new MutationObserver(() => {
          syncAll();
        })
      : null;

  if (mutationObserver && doc.body) {
    mutationObserver.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  }

  const controller: ActiveController = {
    refs: 1,
    minTabStripWidth,
    syncAll,
    teardown() {
      mutationObserver?.disconnect();
      resizeObserver?.disconnect();
      resizeTargets.clear();
    },
  };

  controllers.set(doc, controller);
  syncAll();

  let disposed = false;
  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      controller.refs -= 1;
      if (controller.refs <= 0) {
        controller.teardown();
        controllers.delete(doc);
      }
    },
  };
}
