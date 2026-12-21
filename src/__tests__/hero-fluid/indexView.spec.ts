import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h, nextTick, type Component } from "vue";
import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import IndexView from "@/views/IndexView.vue";
import AsciiMatrixBackground from "@/components/AsciiMatrixBackground.vue";

interface AnimationHandle {
  id: number;
  callback: FrameRequestCallback;
}

const originalScrollY = Object.getOwnPropertyDescriptor(window, "scrollY");
const originalMatchMedia = window.matchMedia;
const originalInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");

let mockScrollY = 0;
let animationId = 0;
let callbacks = new Map<number, FrameRequestCallback>();
let heroProgress = 0;

const installMatchMedia = (reduced: boolean): void => {
  window.matchMedia = vi.fn((query: string) => ({
    matches: query.includes("prefers-reduced-motion") ? reduced : false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
};

const flushAnimationFrame = (timestamp: number): void => {
  const current: AnimationHandle[] = [...callbacks.entries()].map(([id, callback]) => ({
    id,
    callback,
  }));
  callbacks = new Map();

  for (const entry of current) {
    entry.callback(timestamp);
  }
};

const stubs: Record<string, Component> = {
  AsciiMatrixBackground: defineComponent({
    name: "AsciiMatrixBackground",
    props: { active: { type: Boolean, default: true } },
    setup() {
      return () => h("div", { class: "matrix-stub" });
    },
  }),
  FloatingNavBar: defineComponent({
    name: "FloatingNavBar",
    setup() {
      return () => h("div", { class: "nav-stub" });
    },
  }),
  IndexSloganView: defineComponent({
    name: "IndexSloganView",
    setup(_props, { expose }) {
      expose({
        setPageProgress(progress: number) {
          heroProgress = progress;
        },
      });
      return () => h("div", { class: "hero-stub" });
    },
  }),
  IndexIntroView: defineComponent({ setup: () => () => h("section", { class: "intro-stub" }) }),
  IndexShowcaseView: defineComponent({
    setup: () => () => h("section", { class: "showcase-stub" }),
  }),
  IndexNewsView: defineComponent({ setup: () => () => h("section", { class: "news-stub" }) }),
  TextScroll: defineComponent({ setup: () => () => h("div", { class: "text-stub" }) }),
  IndexFooterView: defineComponent({ setup: () => () => h("footer", { class: "footer-stub" }) }),
};

const mountIndex = (): VueWrapper => {
  const pinia = createPinia();
  setActivePinia(pinia);
  return mount(IndexView, { attachTo: document.body, global: { plugins: [pinia], stubs } });
};

const pressKey = (key: string): void => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
};

const advance = (start: number, frames: number, stepMs = 16): number => {
  let now = start;

  for (let frame = 0; frame < frames; frame += 1) {
    now += stepMs;
    flushAnimationFrame(now);
  }

  return now;
};

describe("IndexView 首屏滚动控制", () => {
  beforeEach(() => {
    mockScrollY = 0;
    callbacks = new Map();
    animationId = 0;
    heroProgress = 0;
    installMatchMedia(false);
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    Object.defineProperty(window, "scrollY", { configurable: true, get: () => mockScrollY });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(
      (callback: FrameRequestCallback) => {
        animationId += 1;
        callbacks.set(animationId, callback);
        return animationId;
      },
    );
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id: number) => {
      callbacks.delete(id);
    });
    vi.spyOn(window, "scrollTo").mockImplementation((...args: unknown[]) => {
      const first = args[0];
      const second = args[1];
      mockScrollY =
        typeof first === "object" && first !== null
          ? Number((first as ScrollToOptions).top ?? 0)
          : Number(second ?? 0);
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    window.matchMedia = originalMatchMedia;

    if (originalScrollY) {
      Object.defineProperty(window, "scrollY", originalScrollY);
    }

    if (originalInnerHeight) {
      Object.defineProperty(window, "innerHeight", originalInnerHeight);
    }
  });

  it("PageDown 与 PageUp 驱动同一条可逆非线性翻页，并停留在两端", async () => {
    const wrapper = mountIndex();
    const matrix = wrapper.findComponent(AsciiMatrixBackground);
    expect(matrix.props("active")).toBe(true);

    pressKey("PageDown");
    let now = advance(0, 55);
    await nextTick();
    expect(mockScrollY).toBe(900);
    expect(heroProgress).toBe(1);
    expect(wrapper.find(".index-page").attributes("style")).toContain(
      "--hero-matrix-factor: 0.0000",
    );
    expect(matrix.props("active")).toBe(false);

    pressKey("PageUp");
    now = advance(now, 55);
    await nextTick();
    expect(mockScrollY).toBe(0);
    expect(heroProgress).toBe(0);
    expect(matrix.props("active")).toBe(true);
    wrapper.unmount();
  });

  it("惯性翻过首屏后不接管后续滚动，顶部反向键才触发回程", () => {
    const wrapper = mountIndex();
    mockScrollY = 1240;
    window.dispatchEvent(new Event("scroll"));
    expect(heroProgress).toBe(1);

    pressKey("ArrowUp");
    expect(callbacks.size).toBe(0);

    mockScrollY = 780;
    window.dispatchEvent(new Event("scroll"));
    pressKey("ArrowUp");
    advance(0, 55);
    expect(mockScrollY).toBe(0);
    expect(heroProgress).toBe(0);
    wrapper.unmount();
  });

  it("系统减弱动态时进入静态布局，不安装吸附和施力入口", () => {
    installMatchMedia(true);
    const wrapper = mountIndex();
    expect(wrapper.find(".index-page").classes()).toContain("index-page--static");
    expect(wrapper.find("[role='switch']").exists()).toBe(false);
    expect(wrapper.find("input[type='checkbox']").exists()).toBe(false);

    mockScrollY = 120;
    window.dispatchEvent(new Event("scroll"));
    pressKey("PageDown");
    advance(0, 30);
    expect(mockScrollY).toBe(120);
    expect(heroProgress).toBe(0);
    wrapper.unmount();
  });
});
