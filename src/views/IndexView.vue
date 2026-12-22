<template>
  <div ref="pageRoot" class="index-page" :class="{ 'index-page--static': !motionEnabled }">
    <div class="matrix-global" aria-hidden="true">
      <AsciiMatrixBackground
        :active="matrixActive"
        :matrix-speed="0.9"
        :mutation-probability="0.1"
        :spread-speed="0.95"
      />
    </div>

    <Transition name="floating-nav">
      <FloatingNavBar
        v-show="isNavVisible"
        :aria-label="indexPageNavContent.ariaLabel"
        :items="indexPageNavContent.items"
        :expanded="isNavVisible"
      />
    </Transition>

    <div class="hero-pin">
      <div class="hero-sticky">
        <div class="fullsize">
          <IndexSloganView ref="heroFieldRef" />
        </div>
      </div>
    </div>

    <main ref="contentEl" class="index-content">
      <IndexIntroView />
      <IndexShowcaseView />
      <IndexNewsView />
      <TextScroll text="NetPioneer" />
      <IndexFooterView />
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import AsciiMatrixBackground from "@/components/AsciiMatrixBackground.vue";
import FloatingNavBar from "@/components/FloatingNavBar.vue";
import { useHeroFluidStore } from "@/store/heroFluid";
import { HeroPageController } from "@/store/hero-fluid/pageScrollController";
import indexPageNavContent from "@/pages/index/nav.json";
import IndexFooterView from "@/views/IndexFooterView.vue";
import IndexIntroView from "@/views/IndexIntroView.vue";
import IndexNewsView from "@/views/IndexNewsView.vue";
import IndexShowcaseView from "@/views/IndexShowcaseView.vue";
import IndexSloganView from "@/views/IndexSloganView.vue";
import TextScroll from "@/components/TextScroll.vue";

interface HeroFieldHandle {
  setPageProgress: (progress: number) => void;
}

interface ViewportSize {
  width: number;
  height: number;
}

const store = useHeroFluidStore();
const pageRoot = ref<HTMLElement | null>(null);
const contentEl = ref<HTMLElement | null>(null);
const heroFieldRef = ref<HeroFieldHandle | null>(null);
const matrixActive = ref<boolean>(true);
const isNavVisible = ref<boolean>(false);
const motionEnabled = computed<boolean>(() => store.motionEnabled);

let pageController: HeroPageController | null = null;
let reducedMotionQuery: MediaQueryList | null = null;
let coarsePointerQuery: MediaQueryList | null = null;

const readMediaQuery = (query: string): MediaQueryList | null => {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }

  return window.matchMedia(query);
};

const getViewportMeasurement = (): ViewportSize => {
  return {
    width: Math.max(1, document.documentElement.clientWidth || window.innerWidth),
    height: Math.max(1, window.innerHeight),
  };
};

const initialReducedMotion = readMediaQuery("(prefers-reduced-motion: reduce)")?.matches ?? false;
const initialCoarsePointer = readMediaQuery("(pointer: coarse)")?.matches ?? false;
const initialViewport =
  typeof window === "undefined" ? { width: 1280, height: 800 } : getViewportMeasurement();
store.initializeEnvironment(
  initialReducedMotion,
  initialCoarsePointer,
  initialViewport.width,
  initialViewport.height,
);

const handleReducedMotionChange = (event: MediaQueryListEvent): void => {
  store.setReducedMotion(event.matches);
};

const handleCoarsePointerChange = (event: MediaQueryListEvent): void => {
  store.setCoarsePointer(event.matches);
};

watch(motionEnabled, (enabled: boolean): void => {
  pageController?.setMotionEnabled(enabled);
});

onMounted((): void => {
  reducedMotionQuery = readMediaQuery("(prefers-reduced-motion: reduce)");
  coarsePointerQuery = readMediaQuery("(pointer: coarse)");
  reducedMotionQuery?.addEventListener("change", handleReducedMotionChange);
  coarsePointerQuery?.addEventListener("change", handleCoarsePointerChange);

  if (!pageRoot.value) {
    return;
  }

  pageController = new HeroPageController({
    root: pageRoot.value,
    content: contentEl.value,
    motionEnabled: motionEnabled.value,
    onMatrixActiveChange: (active: boolean): void => {
      matrixActive.value = active;
    },
    onNavVisibleChange: (visible: boolean): void => {
      isNavVisible.value = visible;
    },
    onHeroProgress: (progress: number): void => {
      heroFieldRef.value?.setPageProgress(progress);
    },
  });
  pageController.start();
});

onBeforeUnmount((): void => {
  pageController?.dispose();
  pageController = null;
  reducedMotionQuery?.removeEventListener("change", handleReducedMotionChange);
  coarsePointerQuery?.removeEventListener("change", handleCoarsePointerChange);
});
</script>

<style scoped>
.index-page {
  position: relative;
  min-height: 100vh;
  isolation: isolate;
  /* 装饰层使用负横向 inset 与外溢的 100vw 文本带，裁剪横向溢出但保留竖向吸顶与层叠。 */
  overflow-x: clip;
  background: rgba(var(--bg-rgb), 0.68);
}

.matrix-global {
  position: fixed;
  inset: 0;
  z-index: 0;
  opacity: calc(0.8 * var(--hero-matrix-factor, 1));
  pointer-events: none;
  will-change: opacity;
}

.hero-pin {
  position: relative;
  z-index: 2;
  height: calc(var(--hero-viewport-height, 100svh) + var(--hero-transition-distance, 100svh));
  pointer-events: none;
}

.hero-sticky {
  position: sticky;
  top: 0;
  width: 100%;
  height: var(--hero-viewport-height, 100svh);
}

.fullsize {
  width: 100%;
  height: 100%;
}

.fullsize > :deep(*) {
  height: 100%;
}

.index-content {
  position: relative;
  margin-top: calc(-1 * var(--hero-transition-distance, 100svh));
}

.index-page--static .hero-pin {
  height: var(--hero-viewport-height, 100svh);
}

.index-page--static .index-content {
  margin-top: 0;
}

@media (prefers-reduced-motion: reduce) {
  .matrix-global {
    will-change: auto;
  }
}
</style>
