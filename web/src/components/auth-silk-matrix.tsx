import { useEffect, useRef, type RefObject } from "react";

const STATIC_TIME = 4.2;
const DESKTOP_MIN_WIDTH = 1024;

type QuietRect = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  radius: number;
  feather: number;
};

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, y: number): number {
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return a + (b - a) * ux + (c + (d - c) * ux - (a + (b - a) * ux)) * uy;
}

function fbm(x: number, y: number): number {
  return (
    valueNoise(x, y) * 0.56 +
    valueNoise(x * 2.04 + 17.3, y * 2.04 - 9.1) * 0.3 +
    valueNoise(x * 4.11 - 5.7, y * 4.11 + 13.4) * 0.14
  );
}

function signedBoxDist(px: number, py: number, rect: QuietRect): number {
  const cx = (rect.left + rect.right) * 0.5;
  const cy = (rect.top + rect.bottom) * 0.5;
  const r = Math.min(
    rect.radius,
    (rect.right - rect.left) * 0.5,
    (rect.bottom - rect.top) * 0.5,
  );
  const hx = Math.max(0, (rect.right - rect.left) * 0.5 - r);
  const hy = Math.max(0, (rect.bottom - rect.top) * 0.5 - r);
  const dx = Math.abs(px - cx) - hx;
  const dy = Math.abs(py - cy) - hy;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function fillRoundSquare(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  radius: number,
) {
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, size, size, radius);
    ctx.fill();
    return;
  }
  const r = Math.min(radius, size * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + size, y, x + size, y + size, r);
  ctx.arcTo(x + size, y + size, x, y + size, r);
  ctx.arcTo(x, y + size, x, y, r);
  ctx.arcTo(x, y, x + size, y, r);
  ctx.closePath();
  ctx.fill();
}

function isDarkMode(): boolean {
  if (typeof document === "undefined") return false;
  const root = document.documentElement;
  if (root.classList.contains("dark")) return true;
  const explicit = root.dataset.theme;
  if (explicit === "light") return false;
  if (explicit === "dark") return true;
  return Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches);
}

export function AuthSilkMatrix({
  stageRef,
  panelRef,
  cardRef,
}: {
  stageRef: RefObject<HTMLElement | null>;
  panelRef: RefObject<HTMLDivElement | null>;
  cardRef: RefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const stage = stageRef.current;
    if (!canvas || !stage) return;
    if (
      typeof navigator !== "undefined" &&
      /\bjsdom\b/i.test(navigator.userAgent)
    ) {
      return;
    }

    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext("2d");
    } catch {
      return;
    }
    if (!ctx) return;

    const reducedMotionQuery = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    );
    const colorSchemeQuery = window.matchMedia?.(
      "(prefers-color-scheme: dark)",
    );

    let width = 0;
    let height = 0;
    let isDesktop = false;
    let isWideMobile = false;
    let artWidth = 0;
    let cardTop = 0;
    let themeCenter: { x: number; y: number } | null = null;
    let quietZones: QuietRect[] = [];
    let dark = isDarkMode();
    let reducedMotion = Boolean(reducedMotionQuery?.matches);
    let rafId: number | null = null;
    let running = false;

    const pointer = {
      tx: -9999,
      ty: -9999,
      x: -9999,
      y: -9999,
      active: false,
      strength: 0,
    };

    const toQuietRect = (
      el: Element | null,
      stageRect: DOMRect,
      radius: number,
      feather: number,
    ): QuietRect | null => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return {
        left: r.left - stageRect.left,
        top: r.top - stageRect.top,
        right: r.right - stageRect.left,
        bottom: r.bottom - stageRect.top,
        radius,
        feather,
      };
    };

    const measure = () => {
      const stageRect = stage.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = Math.max(1, Math.floor(stageRect.width));
      height = Math.max(1, Math.floor(stageRect.height));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      isDesktop = width >= DESKTOP_MIN_WIDTH;
      isWideMobile = !isDesktop && width >= 640;
      const cardEl =
        cardRef.current?.querySelector('[data-slot="card"]') ?? cardRef.current;
      const panelEl = panelRef.current;
      if (cardEl) {
        const cardRect = cardEl.getBoundingClientRect();
        cardTop = Math.max(0, cardRect.top - stageRect.top);
        artWidth = isDesktop
          ? Math.max(1, cardRect.left - stageRect.left)
          : width;
      } else if (isDesktop && panelEl) {
        const panelRect = panelEl.getBoundingClientRect();
        cardTop = height * 0.45;
        artWidth = Math.max(1, panelRect.left - stageRect.left);
      } else {
        cardTop = height * 0.45;
        artWidth = width;
      }

      const themeEl = stage.querySelector(".auth-theme-control");
      if (themeEl) {
        const tr = themeEl.getBoundingClientRect();
        themeCenter = {
          x: tr.left - stageRect.left + tr.width * 0.5,
          y: tr.top - stageRect.top + tr.height * 0.5,
        };
      } else {
        themeCenter = null;
      }

      const zones: QuietRect[] = [];
      const cardZone = toQuietRect(
        cardEl,
        stageRect,
        isDesktop ? 28 : 20,
        isDesktop ? 88 : 18,
      );
      if (cardZone) zones.push(cardZone);

      // Only carve an opaque clearance around ThemeControl when its "外观" text label is visible (>= 640px)
      if (isDesktop || isWideMobile) {
        const themeZone = toQuietRect(themeEl, stageRect, 10, 44);
        if (themeZone) zones.push(themeZone);
      }

      for (const el of stage.querySelectorAll(".auth-footer > *")) {
        const footerActionZone = toQuietRect(el, stageRect, 10, 38);
        if (footerActionZone) zones.push(footerActionZone);
      }

      if (isDesktop) {
        for (const el of stage.querySelectorAll(".auth-art-space > *")) {
          const artZone = toQuietRect(el, stageRect, 12, 46);
          if (artZone) zones.push(artZone);
        }
      } else {
        const mobileBrandEl = stage.querySelector(".auth-mobile-brand");
        const mobileBrandZone = toQuietRect(mobileBrandEl, stageRect, 10, 28);
        if (mobileBrandZone) zones.push(mobileBrandZone);
      }

      quietZones = zones;
    };

    const drawFrame = (timeSeconds: number) => {
      if (width <= 1 || height <= 1) return;
      ctx.clearRect(0, 0, width, height);

      if (!reducedMotion) {
        if (pointer.active) {
          pointer.x += (pointer.tx - pointer.x) * 0.14;
          pointer.y += (pointer.ty - pointer.y) * 0.14;
          pointer.strength = Math.min(1, pointer.strength + 0.08);
        } else {
          pointer.strength = Math.max(0, pointer.strength - 0.04);
        }
      } else {
        pointer.strength = 0;
      }

      const pitch = isDesktop ? 13 : 11;
      const tileSize = isDesktop ? 10 : 8;
      const tileRadius = 2;
      const halfTile = tileSize * 0.5;
      const cols = Math.ceil(width / pitch);
      const rows = Math.ceil(height / pitch);
      const safeArtW = Math.max(1, artWidth);
      const sweepPos = ((timeSeconds * 0.14) % 2.2) - 0.35;

      for (let r = 0; r < rows; r++) {
        const py = r * pitch + 2;
        const cy = py + halfTile;
        const v = (py / height) * 2 - 1;
        const desktopEdge =
          1.05 -
          0.14 * (v * v) +
          0.04 * Math.sin(v * 2.2 + timeSeconds * 0.2);

        if (!isDesktop && cy > cardTop + 32) continue;

        for (let c = 0; c < cols; c++) {
          const px = c * pitch + 2;
          const cx = px + halfTile;

          let mask = 1;
          if (isDesktop) {
            const nx = (px + tileSize) / safeArtW;
            if (nx >= desktopEdge) continue;
            mask = 1 - smoothstep(desktopEdge - 0.36, desktopEdge, nx);
          } else {
            // Mobile: seamless upper pixel canopy mirroring desktop's organic curved horizon (zero punched cutouts)
            const u = (cx / width) * 2 - 1;
            const canopySpan = Math.max(96, Math.min(185, cardTop * 0.48));
            const bottomWave =
              cardTop -
              6 +
              26 * Math.sin(u * 1.9 + 0.6 + timeSeconds * 0.18) -
              22 * (u * u);
            if (cy >= bottomWave) continue;
            mask = 1 - smoothstep(bottomWave - canopySpan, bottomWave, cy);
            if (!isWideMobile && themeCenter) {
              // Softly dim tiles right under the icon without punching a dead black/white hole
              const iconDist = Math.hypot(
                cx - themeCenter.x,
                cy - themeCenter.y,
              );
              mask *= 0.32 + 0.68 * smoothstep(14, 58, iconDist);
            }
          }

          for (let i = 0; i < quietZones.length; i++) {
            const zone = quietZones[i]!;
            const dist = signedBoxDist(cx, cy, zone) - 2;
            if (dist <= 0) {
              mask = 0;
              break;
            }
            if (dist < zone.feather) {
              mask *= smoothstep(0, zone.feather, dist);
            }
          }
          if (mask <= 0.008) continue;

          const seed = hash2(c * 3 + 7, r * 5 + 11);
          const speed = 0.45 + seed * 0.75;
          const phase = seed * Math.PI * 2 + (c * 0.14 + r * 0.11);
          const breath = 0.5 + 0.5 * Math.sin(timeSeconds * speed + phase);

          const diag = (cx / width) * 1.1 + (cy / height) * 0.75;
          const wave = Math.exp(-(((diag - sweepPos) / 0.28) ** 2));
          const cluster = fbm(
            c * 0.12 + timeSeconds * 0.06,
            r * 0.12 - timeSeconds * 0.045,
          );

          let raw = cluster * 0.85 + breath * 0.32 + wave * 0.32;
          if (pointer.strength > 0.01) {
            const pd = Math.hypot(cx - pointer.x, cy - pointer.y);
            if (pd < 125) {
              raw += ((1 - pd / 125) ** 2) * pointer.strength * 0.55;
            }
          }

          // Crisp Geist-style quantized brightness tiers with smooth threshold transitions
          const tier1 = smoothstep(0.62, 0.7, raw);
          const tier2 = smoothstep(0.81, 0.88, raw);
          const tier3 = smoothstep(1.03, 1.09, raw);

          if (dark) {
            const level = 0.042 + tier1 * 0.088 + tier2 * 0.17 + tier3 * 0.36;
            const alpha = Math.min(0.88, level * mask);
            if (alpha < 0.004) continue;
            const ch = Math.round(238 + tier3 * 17);
            const chB = Math.round(244 + tier3 * 11);
            ctx.fillStyle = `rgba(${ch}, ${ch}, ${chB}, ${alpha.toFixed(3)})`;
          } else {
            // Anti-glare porcelain-silver to architectural slate-gray pixel tiles on white
            const tone = Math.min(
              1,
              0.07 + tier1 * 0.2 + tier2 * 0.27 + tier3 * 0.32,
            );
            const alpha = Math.min(0.72, (0.14 + tone * 0.58) * mask);
            if (alpha < 0.004) continue;
            const cr = Math.round(206 - tone * 116);
            const cg = Math.round(213 - tone * 113);
            const cb = Math.round(224 - tone * 108);
            ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${alpha.toFixed(3)})`;
          }

          fillRoundSquare(ctx, px, py, tileSize, tileRadius);
        }
      }
    };

    const stopLoop = () => {
      running = false;
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };

    const tick = (now: number) => {
      if (!running) return;
      drawFrame(now * 0.001);
      rafId = requestAnimationFrame(tick);
    };

    const startOrRenderStatic = () => {
      stopLoop();
      if (reducedMotion || document.hidden) {
        drawFrame(STATIC_TIME);
        return;
      }
      running = true;
      rafId = requestAnimationFrame(tick);
    };

    const onPointerMove = (event: PointerEvent) => {
      if (reducedMotion || event.pointerType !== "mouse") return;
      const rect = canvas.getBoundingClientRect();
      const nx = event.clientX - rect.left;
      const ny = event.clientY - rect.top;
      if (!pointer.active) {
        pointer.x = nx;
        pointer.y = ny;
      }
      pointer.tx = nx;
      pointer.ty = ny;
      pointer.active = true;
    };

    const onPointerLeave = () => {
      pointer.active = false;
    };

    const onThemeChange = () => {
      dark = isDarkMode();
      if (!running) drawFrame(STATIC_TIME);
    };

    const onReducedMotionChange = () => {
      reducedMotion = Boolean(reducedMotionQuery?.matches);
      startOrRenderStatic();
    };

    const onVisibilityChange = () => {
      if (document.hidden) {
        stopLoop();
      } else {
        startOrRenderStatic();
      }
    };

    let disposed = false;
    measure();
    startOrRenderStatic();

    const remeasure = () => {
      if (disposed) return;
      measure();
      if (!running) drawFrame(STATIC_TIME);
    };

    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(remeasure)
        : null;
    resizeObserver?.observe(stage);
    if (panelRef.current) resizeObserver?.observe(panelRef.current);
    if (cardRef.current) resizeObserver?.observe(cardRef.current);

    const footerEl = stage.querySelector(".auth-footer");
    const footerObserver =
      footerEl && typeof MutationObserver !== "undefined"
        ? new MutationObserver(remeasure)
        : null;
    if (footerEl) {
      footerObserver?.observe(footerEl, { childList: true });
    }

    document.fonts?.ready?.then(remeasure);

    const mutationObserver =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(onThemeChange)
        : null;
    mutationObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });

    const unsubTheme = window.perpayTheme?.subscribe(onThemeChange);
    reducedMotionQuery?.addEventListener?.("change", onReducedMotionChange);
    colorSchemeQuery?.addEventListener?.("change", onThemeChange);
    document.addEventListener("visibilitychange", onVisibilityChange);
    stage.addEventListener("pointermove", onPointerMove);
    stage.addEventListener("pointerleave", onPointerLeave);

    return () => {
      disposed = true;
      stopLoop();
      resizeObserver?.disconnect();
      footerObserver?.disconnect();
      mutationObserver?.disconnect();
      unsubTheme?.();
      reducedMotionQuery?.removeEventListener?.(
        "change",
        onReducedMotionChange,
      );
      colorSchemeQuery?.removeEventListener?.("change", onThemeChange);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      stage.removeEventListener("pointermove", onPointerMove);
      stage.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [stageRef, panelRef, cardRef]);

  return (
    <canvas
      ref={canvasRef}
      className="auth-silk-canvas"
      aria-hidden="true"
    />
  );
}
