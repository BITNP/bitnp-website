import {
  MATRIX_FADE_END,
  SnapMotion,
  chooseSnapTarget,
  getPageTurnVisualState,
  type SnapTarget,
} from "./pageTurn";
import { clamp, clamp01, lerp } from "./types";

export interface HeroPageControllerOptions {
  root: HTMLElement;
  content: HTMLElement | null;
  motionEnabled: boolean;
  onMatrixActiveChange: (active: boolean) => void;
  onNavVisibleChange: (visible: boolean) => void;
  onHeroProgress: (progress: number) => void;
}

const NAV_REVEAL_SCROLL_Y = 48;
const IDLE_SNAP_DELAY_MS = 140;
const MAX_PAGE_VELOCITY = 8;

/** 集中管理首屏滚动、吸附与输入接管；视图只消费进度和导航状态。 */
export class HeroPageController {
  private readonly root: HTMLElement;
  private readonly content: HTMLElement | null;
  private readonly options: HeroPageControllerOptions;
  private motionEnabled: boolean;
  private started = false;
  private destroyed = false;
  private navVisible = false;
  private matrixActive = true;
  private viewportHeightPx = 1;
  private pageProgress = 0;
  private scrollVelocity = 0;
  private lastScrollSampleY = 0;
  private lastScrollSampleTime = 0;
  private idleSnapTimer: number | null = null;
  private touchActive = false;
  private snapMotion: SnapMotion | null = null;
  private snapAnimationFrame: number | null = null;
  private snapLastTimestamp = 0;

  constructor(options: HeroPageControllerOptions) {
    this.options = options;
    this.root = options.root;
    this.content = options.content;
    this.motionEnabled = options.motionEnabled;
    this.viewportHeightPx = Math.max(1, window.innerHeight);
  }

  start(): void {
    if (this.started) {
      return;
    }

    this.started = true;
    this.destroyed = false;
    this.applyViewportVariables();
    window.addEventListener("scroll", this.handleScroll, { passive: true });
    window.addEventListener("wheel", this.handleWheel, { passive: false });
    window.addEventListener("resize", this.handleResize, { passive: true });
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("pointerdown", this.handlePointerDown, { passive: true });
    window.addEventListener("touchstart", this.handleTouchStart, { passive: true });
    window.addEventListener("touchend", this.handleTouchEnd, { passive: true });
    window.addEventListener("touchcancel", this.handleTouchEnd, { passive: true });
    document.addEventListener("focusin", this.handleFocusIn);

    if (!this.motionEnabled) {
      this.applyStaticState();
      this.updateNavVisibility();
      return;
    }

    const y = this.getScrollY();
    this.lastScrollSampleY = y;
    this.lastScrollSampleTime = performance.now();
    const initialProgress = clamp01(y / this.viewportHeightPx);
    this.applyProgress(initialProgress, true);
    this.updateNavVisibility();

    if (initialProgress > 0 && initialProgress < 1) {
      this.scheduleIdleSnap();
    }
  }

  setMotionEnabled(enabled: boolean): void {
    if (!this.started || this.destroyed || enabled === this.motionEnabled) {
      return;
    }

    this.motionEnabled = enabled;
    this.cancelIdleSnap();
    this.cancelSnapAnimation();
    this.touchActive = false;
    this.scrollVelocity = 0;

    if (!enabled) {
      this.applyStaticState();
      this.updateNavVisibility();
      return;
    }

    this.applyViewportVariables();
    const y = this.getScrollY();
    this.lastScrollSampleY = y;
    this.lastScrollSampleTime = performance.now();
    const p = clamp01(y / this.viewportHeightPx);
    this.applyProgress(p, true);
    this.updateNavVisibility();

    if (p > 0 && p < 1) {
      this.scheduleIdleSnap();
    }
  }

  dispose(): void {
    if (this.destroyed) {
      return;
    }

    this.destroyed = true;
    this.cancelIdleSnap();
    this.cancelSnapAnimation();
    window.removeEventListener("scroll", this.handleScroll);
    window.removeEventListener("wheel", this.handleWheel);
    window.removeEventListener("resize", this.handleResize);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("pointerdown", this.handlePointerDown);
    window.removeEventListener("touchstart", this.handleTouchStart);
    window.removeEventListener("touchend", this.handleTouchEnd);
    window.removeEventListener("touchcancel", this.handleTouchEnd);
    document.removeEventListener("focusin", this.handleFocusIn);
  }

  private getScrollY(): number {
    return Math.max(0, window.scrollY || window.pageYOffset || 0);
  }

  private updateNavVisibility(): void {
    const visible = this.getScrollY() > NAV_REVEAL_SCROLL_Y;

    if (visible !== this.navVisible) {
      this.navVisible = visible;
      this.options.onNavVisibleChange(visible);
    }
  }

  private setMatrixActive(active: boolean): void {
    if (active !== this.matrixActive) {
      this.matrixActive = active;
      this.options.onMatrixActiveChange(active);
    }
  }

  private measureStableViewportHeight(): number {
    const probe = document.createElement("div");
    probe.style.position = "absolute";
    probe.style.top = "0";
    probe.style.left = "0";
    probe.style.width = "0";
    probe.style.height = "100svh";
    probe.style.visibility = "hidden";
    probe.style.pointerEvents = "none";
    this.root.appendChild(probe);
    const measured = probe.getBoundingClientRect().height;
    probe.remove();
    return Math.max(1, measured > 0 ? measured : window.innerHeight);
  }

  private applyViewportVariables(): void {
    this.viewportHeightPx = this.measureStableViewportHeight();
    this.root.style.setProperty("--hero-viewport-height", `${this.viewportHeightPx}px`);
    this.root.style.setProperty("--hero-transition-distance", `${this.viewportHeightPx}px`);
  }

  private cancelIdleSnap(): void {
    if (this.idleSnapTimer !== null) {
      window.clearTimeout(this.idleSnapTimer);
      this.idleSnapTimer = null;
    }
  }

  private cancelSnapAnimation(): void {
    if (this.snapAnimationFrame !== null) {
      window.cancelAnimationFrame(this.snapAnimationFrame);
      this.snapAnimationFrame = null;
    }

    this.snapMotion = null;
    this.snapLastTimestamp = 0;
  }

  private applyProgress(nextProgress: number, force = false): void {
    const p = clamp01(nextProgress);

    if (!force && Math.abs(p - this.pageProgress) < 0.000001) {
      return;
    }

    this.pageProgress = p;

    if (!this.motionEnabled) {
      this.root.style.setProperty("--page-shift", "0px");
      this.root.style.setProperty("--hero-matrix-factor", "1");
      this.setMatrixActive(true);
      return;
    }

    const visual = getPageTurnVisualState(p, this.viewportHeightPx);
    this.root.style.setProperty("--page-shift", `${visual.pageShiftPx.toFixed(3)}px`);
    this.root.style.setProperty("--hero-matrix-factor", visual.matrixOpacity.toFixed(4));
    this.setMatrixActive(p < MATRIX_FADE_END);
    this.options.onHeroProgress(p);
  }

  private applyStaticState(): void {
    this.pageProgress = 0;
    this.scrollVelocity = 0;
    this.root.style.setProperty("--page-shift", "0px");
    this.root.style.setProperty("--hero-matrix-factor", "1");
    this.setMatrixActive(true);
    this.options.onHeroProgress(0);
  }

  private finishSnapAt(target: SnapTarget): void {
    this.cancelSnapAnimation();
    this.scrollVelocity = 0;
    const finalY = target === 1 ? this.viewportHeightPx : 0;
    window.scrollTo(0, finalY);
    this.lastScrollSampleY = this.getScrollY();
    this.lastScrollSampleTime = performance.now();
    this.applyProgress(target, true);
    this.updateNavVisibility();
  }

  private readonly snapTick = (timestamp: number): void => {
    this.snapAnimationFrame = null;

    if (this.destroyed || !this.snapMotion || !this.motionEnabled) {
      this.snapMotion = null;
      return;
    }

    if (this.snapLastTimestamp === 0) {
      this.snapLastTimestamp = timestamp;
    }

    const dt = Math.min(0.25, Math.max(0, (timestamp - this.snapLastTimestamp) / 1000));
    this.snapLastTimestamp = timestamp;
    const nextProgress = this.snapMotion.step(dt);
    const target = this.snapMotion.target;
    this.applyProgress(nextProgress, true);
    window.scrollTo(0, nextProgress * this.viewportHeightPx);

    if (this.snapMotion.done) {
      this.finishSnapAt(target);
      return;
    }

    this.snapAnimationFrame = window.requestAnimationFrame(this.snapTick);
  };

  private startSnap(target: SnapTarget): void {
    if (!this.motionEnabled || this.destroyed) {
      return;
    }

    this.cancelIdleSnap();
    this.cancelSnapAnimation();
    const actualProgress = clamp01(this.getScrollY() / this.viewportHeightPx);

    if (Math.abs(actualProgress - target) < 0.0005) {
      this.finishSnapAt(target);
      return;
    }

    this.snapMotion = new SnapMotion(actualProgress, target);
    this.snapLastTimestamp = 0;
    this.snapAnimationFrame = window.requestAnimationFrame(this.snapTick);
  }

  private releaseSnapForInput(resetSample: boolean): void {
    if (!this.snapMotion) {
      return;
    }

    this.cancelSnapAnimation();
    this.scrollVelocity = 0;

    if (resetSample) {
      this.lastScrollSampleY = this.getScrollY();
      this.lastScrollSampleTime = performance.now();
    }
  }

  private scheduleIdleSnap(delay = IDLE_SNAP_DELAY_MS): void {
    this.cancelIdleSnap();

    if (!this.motionEnabled || this.touchActive || this.destroyed) {
      return;
    }

    this.idleSnapTimer = window.setTimeout(() => {
      this.idleSnapTimer = null;

      if (!this.motionEnabled || this.touchActive || this.snapMotion || this.destroyed) {
        return;
      }

      const p = clamp01(this.getScrollY() / this.viewportHeightPx);

      if (p <= 0 || p >= 1) {
        return;
      }

      this.startSnap(chooseSnapTarget(p, this.scrollVelocity));
    }, delay);
  }

  private readonly handleScroll = (): void => {
    if (this.destroyed) {
      return;
    }

    if (!this.motionEnabled || this.snapMotion) {
      this.updateNavVisibility();
      return;
    }

    const now = performance.now();
    const y = this.getScrollY();
    const dt = (now - this.lastScrollSampleTime) / 1000;
    const p = clamp01(y / this.viewportHeightPx);

    if (this.lastScrollSampleTime > 0 && dt > 0.002 && dt < 0.2) {
      const instantVelocity = clamp(
        (y - this.lastScrollSampleY) / this.viewportHeightPx / dt,
        -MAX_PAGE_VELOCITY,
        MAX_PAGE_VELOCITY,
      );

      if (instantVelocity !== 0) {
        const sameDirection = Math.sign(instantVelocity) === Math.sign(this.scrollVelocity);

        if (!sameDirection || Math.abs(instantVelocity) >= Math.abs(this.scrollVelocity)) {
          this.scrollVelocity = instantVelocity;
        } else {
          this.scrollVelocity = lerp(this.scrollVelocity, instantVelocity, 0.2);
        }
      }
    }

    this.lastScrollSampleY = y;
    this.lastScrollSampleTime = now;
    this.applyProgress(p, true);
    this.updateNavVisibility();

    if (p > 0 && p < 1) {
      this.scheduleIdleSnap();
    } else {
      this.cancelIdleSnap();
      this.scrollVelocity = 0;
    }
  };

  private readonly handleWheel = (event: WheelEvent): void => {
    if (!this.motionEnabled || this.destroyed || event.ctrlKey || event.deltaY === 0) {
      return;
    }

    const direction: SnapTarget = event.deltaY > 0 ? 1 : 0;
    const y = this.getScrollY();
    const p = clamp01(y / this.viewportHeightPx);

    if (this.snapMotion) {
      event.preventDefault();

      if (this.snapMotion.target === direction) {
        return;
      }

      // 反方向滚轮立即接管吸附，从当前画面反向翻回，不等待动画结束。
      this.releaseSnapForInput(true);
      this.cancelIdleSnap();
      this.scrollVelocity = 0;
      this.startSnap(direction);
      return;
    }

    if (direction === 1) {
      // 已完整离开首屏（含背景态）后恢复浏览器原生自由滚动。
      if (p >= 1 - 0.0005) {
        return;
      }
    } else if (y <= 0.5 || y > this.viewportHeightPx + 0.5) {
      return;
    }

    // 滚动意图一出现就立即起势，不再等待空闲定时器或让原生滚动先走一段。
    event.preventDefault();
    this.cancelIdleSnap();
    this.touchActive = false;
    this.scrollVelocity = 0;
    this.startSnap(direction);
  };

  private readonly handleTouchStart = (): void => {
    if (!this.motionEnabled || this.destroyed) {
      return;
    }

    this.touchActive = true;
    this.releaseSnapForInput(true);
    this.cancelIdleSnap();
    this.scrollVelocity = 0;
  };

  private readonly handleTouchEnd = (event: TouchEvent): void => {
    if (event.touches.length > 0) {
      return;
    }

    this.touchActive = false;

    if (this.motionEnabled && !this.destroyed) {
      this.scheduleIdleSnap(180);
    }
  };

  private readonly handlePointerDown = (): void => {
    if (!this.motionEnabled || this.destroyed) {
      return;
    }

    this.releaseSnapForInput(true);
  };

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.motionEnabled || this.destroyed || event.defaultPrevented) {
      return;
    }

    if (event.ctrlKey || event.metaKey || event.altKey || this.isInteractiveTarget(event.target)) {
      return;
    }

    // Home/End 保持浏览器默认跳转语义，吸附动画期间先归还控制权。
    if (event.key === "Home" || event.key === "End") {
      if (this.snapMotion) {
        this.releaseSnapForInput(true);
      }

      this.cancelIdleSnap();
      return;
    }

    let target: SnapTarget | null = null;

    switch (event.key) {
      case "PageDown":
      case "ArrowDown":
        target = 1;
        break;
      case " ":
        target = event.shiftKey ? 0 : 1;
        break;
      case "PageUp":
      case "ArrowUp":
        target = 0;
        break;
      default:
        break;
    }

    if (target === null) {
      return;
    }

    const y = this.getScrollY();

    if (target === 1 && y >= this.viewportHeightPx - 0.5) {
      return;
    }

    if (target === 0 && y > this.viewportHeightPx + 0.5) {
      return;
    }

    event.preventDefault();
    this.releaseSnapForInput(true);
    this.startSnap(target);
  };

  private readonly handleFocusIn = (event: FocusEvent): void => {
    if (!this.motionEnabled || this.destroyed) {
      return;
    }

    const target = event.target;

    if (!(target instanceof Node) || !this.content?.contains(target)) {
      return;
    }

    const p = clamp01(this.getScrollY() / this.viewportHeightPx);

    if (p > 0 && p < 1) {
      this.startSnap(1);
    } else if (p >= 1) {
      this.applyProgress(1, true);
    }
  };

  private readonly handleResize = (): void => {
    if (this.destroyed) {
      return;
    }

    const previousProgress = this.pageProgress;
    const previousHeight = this.viewportHeightPx;
    this.applyViewportVariables();

    if (!this.motionEnabled || Math.abs(this.viewportHeightPx - previousHeight) < 0.5) {
      return;
    }

    this.releaseSnapForInput(false);
    this.cancelIdleSnap();
    const y = this.getScrollY();

    if (previousProgress >= 1 - 0.0001) {
      window.scrollTo(
        0,
        Math.max(this.viewportHeightPx, y + (this.viewportHeightPx - previousHeight)),
      );
      this.applyProgress(1, true);
      return;
    }

    if (previousProgress <= 0.0001) {
      if (y !== 0) {
        window.scrollTo(0, 0);
      }
      this.applyProgress(0, true);
      return;
    }

    const nextProgress = clamp01(y / this.viewportHeightPx);
    this.applyProgress(nextProgress, true);

    if (nextProgress > 0 && nextProgress < 1) {
      this.scheduleIdleSnap();
    }
  };

  private isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) {
      return false;
    }

    return (
      target.closest(
        "input, textarea, select, button, a, [contenteditable='true'], [role='button']",
      ) !== null
    );
  }
}
