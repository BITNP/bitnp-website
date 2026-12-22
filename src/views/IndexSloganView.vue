<template>
  <section class="hero-scene" aria-label="BITNP Slogan">
    <div class="hero-content" aria-hidden="true">
      <img
        v-if="posterUrl"
        class="hero-slogan hero-slogan--poster"
        :class="{ 'hero-slogan--hidden': isEngineVisible }"
        :src="posterUrl"
        alt=""
        draggable="false"
      />
      <img v-else class="hero-slogan" :src="sloganSource" alt="" draggable="false" />
    </div>

    <canvas v-show="motionEnabled" ref="canvasEl" class="hero-fluid-canvas" aria-hidden="true" />
    <span class="sr-only">BITNP Slogan</span>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import sloganSource from "@/assets/BITNP Slogan.orange.svg";
import { useHeroFluidStore } from "@/store/heroFluid";
import { HeroFluidEngine, isCanvas2dAvailable, type BackdropBand } from "@/store/hero-fluid/engine";
import { readHeroPalette } from "@/store/hero-fluid/palette";
import {
  createPixelParticles,
  createPixelPosterDataUrl,
  rasterizeSloganMask,
  type PixelParticle,
} from "@/store/hero-fluid/pixels";

interface ViewportSize {
  width: number;
  height: number;
}

const RESIZE_DEBOUNCE_MS = 160;
const TOOLBAR_HEIGHT_TOLERANCE = 140;
const FRAME_INTERVAL_SECONDS = 1 / 60;
const FRAME_INTERVAL_TOLERANCE_SECONDS = 0.004;

const store = useHeroFluidStore();
const canvasEl = ref<HTMLCanvasElement | null>(null);
const posterUrl = ref<string | null>(null);
const motionEnabled = computed<boolean>(() => store.motionEnabled);
const isEngineVisible = computed<boolean>(() => store.motionEnabled && store.engineReady);

let engine: HeroFluidEngine | null = null;
let particles: PixelParticle[] | null = null;
let artworkPromise: Promise<void> | null = null;
let loopId: number | null = null;
let lastFrameTime = 0;
let frameAccumulator = 0;
let destroyed = false;
let resizeTimer: number | null = null;
let lastViewportWidth = 1;
let lastViewportHeight = 1;
let currentPageProgress = 0;
let bandCacheKey = "";
let bandCache: BackdropBand | null = null;

const getViewportSize = (): ViewportSize => ({
  width: Math.max(1, document.documentElement.clientWidth || window.innerWidth),
  height: Math.max(1, window.innerHeight),
});

const loadArtwork = (): Promise<void> => {
  if (!artworkPromise) {
    artworkPromise = rasterizeSloganMask(sloganSource)
      .then(({ mask }) => {
        particles = createPixelParticles(mask);
        posterUrl.value = createPixelPosterDataUrl(readHeroPalette(), mask);
      })
      .catch(() => {
        artworkPromise = null;
      });
  }

  return artworkPromise;
};

const stopLoop = (): void => {
  if (loopId !== null) {
    window.cancelAnimationFrame(loopId);
    loopId = null;
  }

  lastFrameTime = 0;
  frameAccumulator = 0;
};

const startLoop = (): void => {
  if (loopId !== null || !engine || destroyed) {
    return;
  }

  lastFrameTime = 0;
  frameAccumulator = 0;

  const tick = (now: number): void => {
    loopId = null;

    if (!engine || destroyed) {
      return;
    }

    if (lastFrameTime === 0) {
      lastFrameTime = now;
    }

    const elapsed = Math.min(0.25, Math.max(0, (now - lastFrameTime) / 1000));
    lastFrameTime = now;

    // 不高于 60Hz 时逐帧更新并保留真实时间步长；高刷屏上按 60Hz 预算落帧，
    // 与 main 的 60fps Matrix 背景保持同一运动采样预算，不再逐 rAF 无预算重绘。
    if (elapsed >= FRAME_INTERVAL_SECONDS * 0.98) {
      frameAccumulator = 0;
      engine.update(elapsed);
    } else {
      frameAccumulator += elapsed;

      if (frameAccumulator >= FRAME_INTERVAL_SECONDS - FRAME_INTERVAL_TOLERANCE_SECONDS) {
        let steps = 0;

        while (
          frameAccumulator >= FRAME_INTERVAL_SECONDS - FRAME_INTERVAL_TOLERANCE_SECONDS &&
          steps < 2
        ) {
          frameAccumulator -= FRAME_INTERVAL_SECONDS;
          steps += 1;
        }

        frameAccumulator = Math.max(0, frameAccumulator);
        engine.update(FRAME_INTERVAL_SECONDS * steps);
      }
    }

    loopId = window.requestAnimationFrame(tick);
  };

  loopId = window.requestAnimationFrame(tick);
};

const teardownEngine = (): void => {
  stopLoop();
  store.setEngineReady(false);
  engine?.dispose();
  engine = null;
};

const resolveOrangeBand = (): BackdropBand | null => {
  const scrollY = Math.max(0, window.scrollY || window.pageYOffset || 0);
  const cacheKey = `${currentPageProgress}|${scrollY}|${lastViewportWidth}x${lastViewportHeight}`;

  if (cacheKey === bandCacheKey) {
    return bandCache;
  }

  const section = document.querySelector<HTMLElement>(".view-shell");

  if (!section) {
    bandCacheKey = cacheKey;
    bandCache = null;
    return null;
  }

  const rect = section.getBoundingClientRect();
  const shift = Number.parseFloat(getComputedStyle(section).getPropertyValue("--page-shift")) || 0;
  const top = rect.top + shift;
  const bottom = rect.bottom + shift;

  if (bottom <= 0 || top >= window.innerHeight || bottom <= top) {
    bandCacheKey = cacheKey;
    bandCache = null;
    return null;
  }

  bandCacheKey = cacheKey;
  bandCache = { top, bottom };
  return bandCache;
};

const setupEngine = (): void => {
  if (destroyed || !store.motionEnabled || !particles) {
    return;
  }

  const canvas = canvasEl.value;

  if (!canvas) {
    return;
  }

  const viewport = getViewportSize();
  lastViewportWidth = viewport.width;
  lastViewportHeight = viewport.height;
  teardownEngine();

  if (!isCanvas2dAvailable()) {
    store.setFallback("canvas-unavailable");
    return;
  }

  try {
    engine = new HeroFluidEngine({
      canvas,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      particles,
      palette: readHeroPalette(),
      tier: store.qualityTier,
      playIntro: store.consumeIntro(),
      initialPageProgress: currentPageProgress,
      resolveOrangeBand,
      onTierChange: (tier) => store.setQualityTier(tier),
    });
  } catch {
    teardownEngine();
    store.setFallback(isCanvas2dAvailable() ? "engine-error" : "canvas-unavailable");
    return;
  }

  engine.setPageProgress(currentPageProgress);
  store.setEngineReady(true);

  if (!document.hidden) {
    startLoop();
  }
};

const initialize = async (): Promise<void> => {
  await loadArtwork();

  if (destroyed || !particles) {
    if (!destroyed && store.motionEnabled) {
      store.setFallback(isCanvas2dAvailable() ? "engine-error" : "canvas-unavailable");
    }
    return;
  }

  if (store.motionEnabled) {
    setupEngine();
  }
};

const handlePointerMove = (event: PointerEvent): void => {
  if (event.pointerType === "touch" || (event.pointerType === "pen" && event.buttons !== 0)) {
    return;
  }

  engine?.setPointerSample(event.clientX, event.clientY);
};

const handlePointerReset = (): void => {
  engine?.clearPointer();
};

const handleVisibilityChange = (): void => {
  if (document.hidden) {
    stopLoop();
  } else if (engine && store.motionEnabled) {
    startLoop();
  }
};

const handleResize = (): void => {
  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer);
  }

  resizeTimer = window.setTimeout(() => {
    resizeTimer = null;

    if (destroyed) {
      return;
    }

    const viewport = getViewportSize();
    const widthChanged = viewport.width !== lastViewportWidth;
    const heightChanged =
      Math.abs(viewport.height - lastViewportHeight) >= TOOLBAR_HEIGHT_TOLERANCE;

    if (!widthChanged && !heightChanged) {
      return;
    }

    lastViewportWidth = viewport.width;
    lastViewportHeight = viewport.height;
    engine?.resize(viewport.width, viewport.height);
  }, RESIZE_DEBOUNCE_MS);
};

const setPageProgress = (progress: number): void => {
  currentPageProgress = Math.min(1, Math.max(0, progress));
  engine?.setPageProgress(currentPageProgress);
};

watch(
  () => store.motionEnabled,
  (enabled: boolean): void => {
    if (destroyed) {
      return;
    }

    if (enabled) {
      if (particles) {
        setupEngine();
      } else {
        void initialize();
      }
    } else {
      teardownEngine();
    }
  },
);

onMounted((): void => {
  const viewport = getViewportSize();
  lastViewportWidth = viewport.width;
  lastViewportHeight = viewport.height;
  window.addEventListener("resize", handleResize, { passive: true });
  window.addEventListener("pointermove", handlePointerMove, { passive: true });
  window.addEventListener("pointerover", handlePointerMove, { passive: true });
  window.addEventListener("blur", handlePointerReset);
  document.documentElement.addEventListener("pointerleave", handlePointerReset);
  document.addEventListener("visibilitychange", handleVisibilityChange);
  void initialize();
});

onBeforeUnmount((): void => {
  destroyed = true;

  if (resizeTimer !== null) {
    window.clearTimeout(resizeTimer);
    resizeTimer = null;
  }

  window.removeEventListener("resize", handleResize);
  window.removeEventListener("pointermove", handlePointerMove);
  window.removeEventListener("pointerover", handlePointerMove);
  window.removeEventListener("blur", handlePointerReset);
  document.documentElement.removeEventListener("pointerleave", handlePointerReset);
  document.removeEventListener("visibilitychange", handleVisibilityChange);
  teardownEngine();
});

defineExpose({ setPageProgress });
</script>

<style scoped>
.hero-scene {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  min-height: 100vh;
  min-height: 100svh;
  pointer-events: none;
}

.hero-content {
  position: relative;
  z-index: 2;
  display: grid;
  place-items: center;
  width: min(100%, 1120px);
}

.hero-slogan {
  display: block;
  width: 100%;
  height: auto;
  transition:
    opacity 180ms ease,
    visibility 180ms ease;
}

.hero-slogan--hidden {
  visibility: hidden;
  opacity: 0;
}

.hero-fluid-canvas {
  position: fixed;
  inset: 0;
  z-index: 2;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;

  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (prefers-reduced-motion: reduce) {
  .hero-slogan {
    transition: none;
  }
}
</style>
