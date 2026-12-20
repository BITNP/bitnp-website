<template>
  <section
    ref="scene"
    class="hero-scene"
    aria-label="网络无限，开拓不懈"
    @pointerdown="pointerDown"
    @pointermove="pointerMove"
    @pointerleave="clearPointer"
    @pointercancel="clearPointer"
    @pointerup="clearPointer"
  >
    <div class="hero-content">
      <img
        ref="slogan"
        class="hero-slogan"
        :class="{ 'hero-slogan--particles': canvasVisible }"
        :src="sloganImage"
        alt="网络无限，开拓不懈"
        width="3710"
        height="1829"
        loading="eager"
      />
    </div>

    <canvas ref="canvas" v-show="canvasVisible" class="hero-layer" aria-hidden="true"></canvas>

    <div v-if="reducesMotion || failed" class="water-controls">
      <button v-if="reducesMotion" type="button" :aria-pressed="playMotion" @click="toggleMotion">
        {{ playMotion ? "停止水流特效" : "播放水流特效" }}
      </button>
      <template v-if="failed">
        <span role="status">水流特效加载失败</span>
        <button type="button" @click="reloadPage">刷新页面</button>
      </template>
    </div>

    <aside v-if="debug && canvasVisible" class="water-debug">
      <button type="button" :aria-expanded="gridVisible" @click="toggleGrid">网格</button>
      <div v-if="gridVisible" class="water-readout">
        <span>{{ cellCount.toLocaleString() }} 活跃单元 · {{ engine }}</span>
        <button type="button" :aria-pressed="testing" @click="toggleStress">
          {{ testing ? "停止压测" : "7,000 格压测" }}
        </button>
        <span class="water-status" role="status">{{ status }}</span>
      </div>
    </aside>
    <canvas v-if="debug" ref="grid" class="hero-layer" aria-hidden="true"></canvas>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import sloganImage from "@/assets/BITNP Slogan.orange.svg";
import type { SloganParticles } from "@/store/sloganParticles";
import { stepSeconds, stressPoint, WaterStressTest } from "@/store/slogan-water/stress";

interface PointerSample {
  x: number;
  y: number;
  time: number;
}

interface TouchGesture {
  id: number;
  x: number;
  y: number;
  horizontal: boolean;
}

const scene = ref<HTMLElement>();
const slogan = ref<HTMLImageElement>();
const canvas = ref<HTMLCanvasElement>();
const grid = ref<HTMLCanvasElement>();
const canvasVisible = ref<boolean>(false);
const reducesMotion = ref<boolean>(false);
const playMotion = ref<boolean>(false);
const failed = ref<boolean>(false);
const debug = ref<boolean>(false);
const gridVisible = ref<boolean>(false);
const testing = ref<boolean>(false);
const cellCount = ref<number>(0);
const engine = ref<string>("");
const status = ref<string>("");

let animation: SloganParticles | undefined;
let run: WaterStressTest | undefined;
let motion: MediaQueryList | undefined;
let inView = true;
let mounted = false;
let initializing = false;
let frameId = 0;
let frameAt = 0;
let layoutPending = true;
let meshRevision = -1;
let previous: PointerSample | undefined;
let gesture: TouchGesture | undefined;
let intersection: IntersectionObserver | undefined;
let resize: ResizeObserver | undefined;

function motionEnabled(): boolean {
  return !reducesMotion.value || playMotion.value;
}

function canRun(): boolean {
  return mounted && inView && motionEnabled() && !document.hidden;
}

function syncMotion(): void {
  reducesMotion.value = motion?.matches ?? false;
  playMotion.value = false;
  sync();
}

function toggleMotion(): void {
  playMotion.value = !playMotion.value;
  sync();
}

function reloadPage(): void {
  window.location.reload();
}

function schedule(): void {
  if (canRun() && !frameId) frameId = requestAnimationFrame(tick);
}

function updateLayout(): void {
  if (!scene.value || !slogan.value || !animation) return;
  const { clientWidth, clientHeight } = scene.value;
  const sloganWidth = slogan.value.offsetWidth;
  if (!clientWidth || !clientHeight || !sloganWidth) return;
  animation.resize(clientWidth, clientHeight, sloganWidth);
  if (grid.value) {
    const density = Math.min(2, window.devicePixelRatio || 1);
    grid.value.width = Math.round(clientWidth * density);
    grid.value.height = Math.round(clientHeight * density);
  }
  layoutPending = false;
  meshRevision = -1;
}

function drawGrid(): void {
  if (!animation || !grid.value || !slogan.value || !scene.value || !gridVisible.value) return;
  const water = animation.water;
  if (meshRevision === water.meshRevision) return;
  const layer = grid.value;
  const context = layer.getContext("2d");
  if (!context) return;
  meshRevision = water.meshRevision;
  const unit = (7 * slogan.value.offsetWidth * layer.width) / (1120 * scene.value.clientWidth);
  const originX = layer.width / 2 - 112 * unit;
  const originY = layer.height / 2 - 72 * unit;
  context.clearRect(0, 0, layer.width, layer.height);
  context.strokeStyle = "rgba(18, 103, 112, 0.38)";
  context.lineWidth = Math.min(2, window.devicePixelRatio || 1);
  context.beginPath();
  water.forEachCell((x, y, span) => {
    context.rect(originX + x * unit, originY + y * unit, span * unit, span * unit);
  });
  context.stroke();
  cellCount.value = water.activeCells;
}

function runStep(seconds: number): void {
  if (!run || !animation) return;
  const { water } = animation;
  run.elapsed += seconds;
  const steps = Math.min(3, Math.floor(run.elapsed / stepSeconds + 1e-8));
  for (let index = 0; index < steps && !run.finished; index++) {
    run.elapsed -= stepSeconds;
    const [x, y] = stressPoint(run.steps);
    const [ex, ey] = stressPoint(run.steps + 1);
    water.stroke(x, y, ex, ey, stepSeconds);
    const start = performance.now();
    water.step(stepSeconds);
    run.record(water.activeCells, performance.now() - start);
  }
  animation.paint();
  if (run.finished) {
    status.value = run.summary();
    testing.value = false;
    run = undefined;
  } else if (run.steps % 12 < steps) {
    status.value = run.progress;
  }
}

function tick(now: number): void {
  frameId = 0;
  if (!canRun() || !animation) return;
  if (layoutPending) updateLayout();
  const seconds = frameAt ? Math.min(0.025, Math.max(0.001, (now - frameAt) / 1000)) : 1 / 60;
  frameAt = now;
  if (run) runStep(seconds);
  else animation.frame(seconds);
  drawGrid();
  if (run || animation.active) schedule();
  else frameAt = 0;
}

function clearPointer(): void {
  previous = undefined;
  gesture = undefined;
}

function stopStress(): void {
  if (!run) return;
  run = undefined;
  testing.value = false;
  status.value = "压测已停止";
}

function toggleGrid(): void {
  gridVisible.value = !gridVisible.value;
  meshRevision = -1;
  if (gridVisible.value) drawGrid();
  else {
    if (grid.value)
      grid.value.getContext("2d")?.clearRect(0, 0, grid.value.width, grid.value.height);
    stopStress();
  }
}

function toggleStress(): void {
  if (run) {
    stopStress();
    return;
  }
  if (!animation || !canRun()) return;
  clearPointer();
  animation.finishIntro();
  animation.resetWater();
  run = new WaterStressTest();
  testing.value = true;
  status.value = run.progress;
  schedule();
}

async function initialize(): Promise<void> {
  if (initializing || failed.value || !canvas.value) return;
  initializing = true;
  const target = canvas.value;
  try {
    const { SloganParticles } = await import("@/store/sloganParticles");
    const particles = await SloganParticles.create(target);
    if (!mounted) return;
    animation = particles;
    engine.value = particles.water.kind;
    layoutPending = true;
    sync();
  } catch {
    if (mounted) failed.value = true;
  } finally {
    initializing = false;
  }
}

function sync(): void {
  if (!canRun()) {
    cancelAnimationFrame(frameId);
    frameId = frameAt = 0;
    clearPointer();
    stopStress();
    if (!motionEnabled()) {
      canvasVisible.value = false;
      animation?.finishIntro();
      animation?.resetWater();
      if (gridVisible.value) toggleGrid();
    }
    return;
  }
  if (!animation) {
    void initialize();
    return;
  }
  if (layoutPending) updateLayout();
  canvasVisible.value = true;
  schedule();
}

function pointerDown(event: PointerEvent): void {
  if (event.isPrimary && event.pointerType === "touch") {
    previous = undefined;
    gesture = { id: event.pointerId, x: event.clientX, y: event.clientY, horizontal: false };
  }
}

function pointerMove(event: PointerEvent): void {
  if (!event.isPrimary || run || !animation || !canRun() || !scene.value || !slogan.value) return;
  if (event.target instanceof Element && event.target.closest(".water-debug, .water-controls")) {
    clearPointer();
    return;
  }
  if (event.pointerType === "touch") {
    if (gesture?.id !== event.pointerId) return;
    if (!gesture.horizontal) {
      const x = Math.abs(event.clientX - gesture.x);
      const y = Math.abs(event.clientY - gesture.y);
      if (Math.max(x, y) < 9) return;
      if (x <= y * 1.35) {
        clearPointer();
        return;
      }
      gesture.horizontal = true;
    }
  }

  const { left, top, width, height } = scene.value.getBoundingClientRect();
  const scale = slogan.value.offsetWidth / 1120;
  if (!scale) return;
  const next: PointerSample = {
    x: (event.clientX - left - width / 2) / scale,
    y: (event.clientY - top - height / 2) / scale,
    time: event.timeStamp,
  };
  if (previous) {
    const elapsed = (next.time - previous.time) / 1000;
    if (elapsed > 0 && elapsed < 0.18) {
      animation.stroke(previous.x, previous.y, next.x, next.y, elapsed);
      schedule();
    }
  }
  previous = next;
}

function markLayout(): void {
  layoutPending = true;
  schedule();
}

onMounted(() => {
  mounted = true;
  debug.value = new URLSearchParams(window.location.search).has("water-debug");
  motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  if (motion?.addEventListener) motion.addEventListener("change", syncMotion);
  else motion?.addListener(syncMotion);
  document.addEventListener("visibilitychange", sync);
  window.addEventListener("resize", markLayout);
  if (scene.value && typeof ResizeObserver === "function") {
    resize = new ResizeObserver(markLayout);
    resize.observe(scene.value);
  }
  if (scene.value && typeof IntersectionObserver === "function") {
    intersection = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      sync();
    });
    intersection.observe(scene.value);
  }
  syncMotion();
});

onBeforeUnmount(() => {
  mounted = false;
  cancelAnimationFrame(frameId);
  if (motion?.removeEventListener) motion.removeEventListener("change", syncMotion);
  else motion?.removeListener(syncMotion);
  document.removeEventListener("visibilitychange", sync);
  window.removeEventListener("resize", markLayout);
  resize?.disconnect();
  intersection?.disconnect();
});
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
  touch-action: pan-y pinch-zoom;
}

.hero-content {
  position: relative;
  width: min(100%, 1120px);
}

.hero-slogan {
  display: block;
  width: 100%;
  height: auto;
}

.hero-slogan--particles {
  opacity: 0;
}

.hero-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

.water-debug {
  position: absolute;
  z-index: 1;
  top: 1.25rem;
  right: 1.25rem;
  display: grid;
  justify-items: end;
  gap: 0.35rem;
  max-width: calc(100% - 2.5rem);
  color: var(--text);
  font-size: 0.75rem;
}

.water-controls button,
.water-debug button,
.water-readout {
  padding: 0.35rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 0.5rem;
  background: var(--bg);
  color: inherit;
  font: inherit;
}

.water-controls button,
.water-debug button {
  cursor: pointer;
}

.water-controls {
  position: absolute;
  z-index: 1;
  right: 1.25rem;
  bottom: max(1.25rem, env(safe-area-inset-bottom));
  left: 1.25rem;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 0.4rem;

  color: var(--text);
  font-size: 0.8rem;
}

.water-readout {
  display: grid;
  gap: 0.35rem;
}

.water-status {
  white-space: pre-line;
}
</style>
