<template>
  <section class="hero-scene" aria-label="BITNP Slogan">
    <div class="hero-content">
      <PixelMatrix
        auto-solve
        full-screen
        :columns="SLOGAN_MATRIX_COLUMNS"
        :initial-pattern="SLOGAN_INITIAL_PATTERN"
        :recovery-delay-ms="DISTURBANCE_RECOVERY_DELAY_MS"
        :solve-duration-ms="SOLVE_DURATION_MS"
        :solve-easing-exponent="SOLVE_EASING_EXPONENT"
        aria-label="网络无限，开拓不懈"
      />
    </div>
  </section>
</template>

<script setup lang="ts">
import PixelMatrix from "@/components/PixelMatrix.vue";
import { SLOGAN_INITIAL_PATTERN, SLOGAN_MATRIX_COLUMNS } from "@/pages/index/sloganPattern";
const DISTURBANCE_RECOVERY_DELAY_MS: number = 500;
const SOLVE_DURATION_MS: number = 2200;
const SOLVE_EASING_EXPONENT: number = 2.2;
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
  width: 100%;
  height: 100%;
  box-sizing: border-box;
}
</style>
