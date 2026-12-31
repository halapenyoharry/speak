import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MIN_TAB_STRIP_WIDTH_PX,
  TAB_WRAP_CSS,
  installTabWrap,
  measureHeaderActionsWidth,
  shouldStackHeaderActions,
  syncHeaderWrapState,
} from "./tab-wrap.ts";

interface FakeBox {
  clientWidth?: number;
  offsetWidth?: number;
  scrollLeft?: number;
  scrollTop?: number;
}

class FakeElement {
  tagName: string;
  className = "";
  textContent = "";
  scrollLeft = 0;
  scrollTop = 0;
  clientWidth = 0;
  offsetWidth = 0;
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  private attrs = new Map<string, string>();

  constructor(tagName: string, className = "", box: FakeBox = {}) {
    this.tagName = tagName.toUpperCase();
    this.className = className;
    if (box.clientWidth !== undefined) this.clientWidth = box.clientWidth;
    if (box.offsetWidth !== undefined) this.offsetWidth = box.offsetWidth;
    if (box.scrollLeft !== undefined) this.scrollLeft = box.scrollLeft;
    if (box.scrollTop !== undefined) this.scrollTop = box.scrollTop;
  }

  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (cls: string) => read().includes(cls),
      add: (...items: string[]) => {
        const set = new Set(read());
        for (const item of items) set.add(item);
        this.className = [...set].join(" ");
      },
      remove: (...items: string[]) => {
        const removeSet = new Set(items);
        this.className = read()
          .filter((c) => !removeSet.has(c))
          .join(" ");
      },
    };
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  private matchesSimple(selector: string): boolean {
    if (selector === 'style[data-exo-tab-wrap="true"]') {
      return this.tagName === "STYLE" && this.getAttribute("data-exo-tab-wrap") === "true";
    }
    if (selector === ".dv-tabs-and-actions-container") {
      return this.classList.contains("dv-tabs-and-actions-container");
    }
    if (selector === ".dv-tabs-container") {
      return this.classList.contains("dv-tabs-container");
    }
    if (selector.startsWith(".")) {
      return this.classList.contains(selector.slice(1));
    }
    return false;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.matchesSimple(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  head = new FakeElement("head");
  body = new FakeElement("body");
  documentElement = new FakeElement("html");

  constructor() {
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  querySelector(selector: string): FakeElement | null {
    return this.documentElement.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

function buildFakeHeader(opts: {
  vertical?: boolean;
  headerWidth: number;
  preWidth?: number;
  leftWidth?: number;
  rightWidth?: number;
  scrollLeft?: number;
}) {
  const header = new FakeElement(
    "div",
    opts.vertical
      ? "dv-tabs-and-actions-container dv-groupview-header-vertical"
      : "dv-tabs-and-actions-container",
    { clientWidth: opts.headerWidth, offsetWidth: opts.headerWidth },
  );
  const pre = new FakeElement("div", "dv-pre-actions-container", {
    offsetWidth: opts.preWidth ?? 0,
  });
  const scrollable = new FakeElement("div", "dv-scrollable");
  const tabsList = new FakeElement(
    "div",
    opts.vertical ? "dv-tabs-container dv-tabs-container-vertical" : "dv-tabs-container dv-horizontal",
    { scrollLeft: opts.scrollLeft ?? 0 },
  );
  scrollable.appendChild(tabsList);
  const left = new FakeElement("div", "dv-left-actions-container", {
    offsetWidth: opts.leftWidth ?? 0,
  });
  const voidEl = new FakeElement("div", "dv-void-container");
  const right = new FakeElement("div", "dv-right-actions-container", {
    offsetWidth: opts.rightWidth ?? 0,
  });
  header.appendChild(pre);
  header.appendChild(scrollable);
  header.appendChild(left);
  header.appendChild(voidEl);
  header.appendChild(right);
  return { header, tabsList, pre, left, right };
}

test("shouldStackHeaderActions keeps actions inline on 390px phone and 1440px desktop headers", () => {
  // 390px phone minus 26px left edge = 364px header; 36px left action + 72px right actions = 108px -> 256px left for tabs.
  assert.equal(shouldStackHeaderActions(364, 108), false);
  // Desktop group header 470px minus 105px right actions = 365px left for tabs.
  assert.equal(shouldStackHeaderActions(470, 105), false);
});

test("shouldStackHeaderActions stacks actions beneath tabs when ultra-narrow width would crush tab labels", () => {
  // 220px viewport minus 26px left edge = 194px header; 108px actions leaves 86px (< 140px).
  assert.equal(shouldStackHeaderActions(194, 108), true);
  // When there are no header action buttons (actionsWidth === 0), stacking is unnecessary.
  assert.equal(shouldStackHeaderActions(120, 0), false);
  // Fixed-point check: stacking leaves headerWidth and intrinsic actionsWidth unchanged, so re-evaluation never oscillates.
  const first = shouldStackHeaderActions(194, 108, DEFAULT_MIN_TAB_STRIP_WIDTH_PX);
  const second = shouldStackHeaderActions(194, 108, DEFAULT_MIN_TAB_STRIP_WIDTH_PX);
  assert.equal(first, true);
  assert.equal(second, first);
});

test("syncHeaderWrapState stacks narrow horizontal headers, resets stray horizontal scroll, and ignores vertical edge strips", () => {
  const narrow = buildFakeHeader({
    headerWidth: 194,
    leftWidth: 36,
    rightWidth: 72,
    scrollLeft: 48,
  });
  assert.equal(measureHeaderActionsWidth(narrow.header as unknown as HTMLElement), 108);

  syncHeaderWrapState(narrow.header as unknown as HTMLElement);
  assert.equal(narrow.header.getAttribute("data-exo-tab-actions-stacked"), "true");
  assert.equal(narrow.tabsList.scrollLeft, 0);

  // Widening the same header clears stacked mode cleanly.
  narrow.header.clientWidth = 364;
  syncHeaderWrapState(narrow.header as unknown as HTMLElement);
  assert.equal(narrow.header.hasAttribute("data-exo-tab-actions-stacked"), false);

  // Left-edge vertical strip (26px wide) must never be tagged or altered.
  const verticalEdge = buildFakeHeader({
    vertical: true,
    headerWidth: 26,
    rightWidth: 0,
    scrollLeft: 12,
  });
  syncHeaderWrapState(verticalEdge.header as unknown as HTMLElement);
  assert.equal(verticalEdge.header.hasAttribute("data-exo-tab-actions-stacked"), false);
  assert.equal(verticalEdge.tabsList.scrollLeft, 12);
});

test("installTabWrap injects self-contained wrap CSS idempotently and excludes vertical edge strips", () => {
  assert.match(TAB_WRAP_CSS, /:not\(\.dv-groupview-header-vertical\)/);
  assert.match(TAB_WRAP_CSS, /:not\(\.dv-tabs-container-vertical\)/);
  assert.match(TAB_WRAP_CSS, /flex-wrap:\s*wrap/);
  assert.match(TAB_WRAP_CSS, /text-overflow:\s*ellipsis/);
  assert.match(TAB_WRAP_CSS, /visibility:\s*inherit/);

  const doc = new FakeDocument();
  const { header } = buildFakeHeader({ headerWidth: 190, leftWidth: 36, rightWidth: 72 });
  doc.body.appendChild(header);

  const handleA = installTabWrap({ document: doc as unknown as Document });
  const handleB = installTabWrap({ document: doc as unknown as Document });

  const styles = doc.querySelectorAll('style[data-exo-tab-wrap="true"]');
  assert.equal(styles.length, 1);
  assert.equal(header.getAttribute("data-exo-tab-actions-stacked"), "true");

  handleB.dispose();
  handleA.dispose();
});
