import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import type { Pinia } from "pinia";
import IndexSloganView from "@/views/IndexSloganView.vue";
import { useHeroFluidStore } from "@/store/heroFluid";

vi.mock("@/store/hero-fluid/pixels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/store/hero-fluid/pixels")>();
  const mask = new Uint8Array(1);
  mask[0] = 1;

  return {
    ...actual,
    rasterizeSloganMask: vi.fn(async () => ({ mask, count: 1 })),
    createPixelParticles: vi.fn(() => []),
  };
});

describe("IndexSloganView 降级", () => {
  let pinia: Pinia;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("Canvas2D 不可用时显示像素海报，不保留引擎循环", async () => {
    const store = useHeroFluidStore();
    store.initializeEnvironment(false, false, 1024, 768);
    store.setQualityTier("medium");
    const wrapper = mount(IndexSloganView, { global: { plugins: [pinia] } });

    await flushPromises();
    expect(store.fallbackReason).toBe("canvas-unavailable");
    expect(store.engineReady).toBe(false);
    expect(store.motionEnabled).toBe(false);
    expect(wrapper.find(".hero-slogan--poster").exists()).toBe(true);
    expect((wrapper.find("canvas").element as HTMLCanvasElement).style.display).toBe("none");
    expect(wrapper.find("[role='switch']").exists()).toBe(false);
    wrapper.unmount();
  });

  it("系统减弱动态时只显示静态像素海报，不启动引擎", async () => {
    const store = useHeroFluidStore();
    store.initializeEnvironment(true, false, 1024, 768);
    const wrapper = mount(IndexSloganView, { global: { plugins: [pinia] } });
    await flushPromises();

    expect(store.motionEnabled).toBe(false);
    expect(store.fallbackReason).toBe("none");
    expect(store.engineReady).toBe(false);
    expect(wrapper.find(".hero-slogan--poster").exists()).toBe(true);
    expect(wrapper.find(".hero-slogan--poster").classes()).not.toContain("hero-slogan--hidden");
    wrapper.unmount();
  });
});
