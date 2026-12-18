<template>
  <section class="hero-scene" aria-label="BITNP Slogan">
    <div class="hero-content">
      <PixelMatrix
        auto-solve
        :columns="SLOGAN_MATRIX_COLUMNS"
        :disturbance-mode="DISTURBANCE_MODE"
        :initial-pattern="SLOGAN_INITIAL_PATTERN"
        :recovery-delay-ms="DISTURBANCE_RECOVERY_DELAY_MS"
        aria-label="网络无限，开拓不懈"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import PixelMatrix from "@/components/PixelMatrix.vue";
import { SLOGAN_INITIAL_PATTERN, SLOGAN_MATRIX_COLUMNS } from "@/pages/index/sloganPattern";
import type { PixelMatrixDisturbanceMode } from "@/store/pixelMatrix";

const DISTURBANCE_MODE: PixelMatrixDisturbanceMode = "cross";
const DISTURBANCE_RECOVERY_DELAY_MS: number = 500;
</script>

<style scoped>
.hero-scene {
  position: relative;
  isolation: isolate;
  overflow: clip;

  display: grid;
  place-items: center;

  min-height: 100vh;
  min-height: 100dvh;
}

.hero-content {
  width: min(100%, 1184px);
  padding: 0 32px;
  box-sizing: border-box;
}

@media (max-width: 640px) {
  .hero-content {
    padding: 0 16px;
  }
}
</style>
