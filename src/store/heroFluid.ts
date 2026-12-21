import { computed, ref } from "vue";
import { defineStore } from "pinia";
import { getInitialQualityTier, type HeroQualityTier } from "./hero-fluid/types";

export type HeroFallbackReason = "none" | "canvas-unavailable" | "engine-error";

export const useHeroFluidStore = defineStore("heroFluid", () => {
  const reducedMotion = ref(false);
  const coarsePointer = ref(false);
  const fallbackReason = ref<HeroFallbackReason>("none");
  const engineReady = ref(false);
  const qualityTier = ref<HeroQualityTier>("high");

  const motionEnabled = computed<boolean>(() => {
    return !reducedMotion.value && fallbackReason.value === "none";
  });

  const initializeEnvironment = (
    prefersReducedMotion: boolean,
    hasCoarsePointer: boolean,
    viewportWidth: number,
    viewportHeight: number,
  ): void => {
    reducedMotion.value = prefersReducedMotion;
    coarsePointer.value = hasCoarsePointer;
    qualityTier.value = getInitialQualityTier(viewportWidth, viewportHeight, hasCoarsePointer);
  };

  const setReducedMotion = (matches: boolean): void => {
    reducedMotion.value = matches;

    if (matches) {
      engineReady.value = false;
    }
  };

  const setCoarsePointer = (matches: boolean): void => {
    coarsePointer.value = matches;
  };

  const setQualityTier = (tier: HeroQualityTier): void => {
    qualityTier.value = tier;
  };

  const setEngineReady = (ready: boolean): void => {
    engineReady.value = ready;
  };

  const setFallback = (reason: Exclude<HeroFallbackReason, "none">): void => {
    fallbackReason.value = reason;
    engineReady.value = false;
  };

  const clearFallback = (): void => {
    fallbackReason.value = "none";
  };

  return {
    reducedMotion,
    coarsePointer,
    fallbackReason,
    engineReady,
    qualityTier,
    motionEnabled,
    initializeEnvironment,
    setReducedMotion,
    setCoarsePointer,
    setQualityTier,
    setEngineReady,
    setFallback,
    clearFallback,
  };
});
