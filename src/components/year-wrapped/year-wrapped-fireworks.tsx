"use client";

import { useEffect, useRef } from "react";

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  ttl: number;
  life: number;
  size: number;
  color: string;
};

const PALETTES = [
  ["#ffd37a", "#f5a524", "#fff7e8", "#ffb13b", "#ffe4b5"],
  ["#f5a524", "#ffe4b5", "#f5f0e6", "#ffc15a"],
  ["#ff8b98", "#ffd37a", "#f5f0e6", "#43d9a3"],
  ["#ad8cff", "#ffc15a", "#f5f0e6", "#f5a524"],
  ["#43d9a3", "#ffd37a", "#f5f0e6", "#f5a524"],
];

const SHOTS: [number, number, number, number, number, number][] = [
  [0.5, 0.36, 132, 0, 1.22, 20],
  [0.22, 0.31, 84, 1, 0.95, 160],
  [0.78, 0.32, 96, 2, 1.05, 280],
  [0.5, 0.16, 66, 3, 0.86, 420],
  [0.34, 0.57, 56, 1, 0.76, 560],
  [0.67, 0.58, 56, 4, 0.78, 680],
  [0.15, 0.58, 40, 3, 0.66, 810],
  [0.86, 0.18, 42, 2, 0.72, 920],
  [0.5, 0.35, 100, 0, 1.1, 980],
  [0.3, 0.28, 55, 2, 0.8, 1180],
  [0.72, 0.3, 55, 1, 0.8, 1280],
];

/** Canvas fireworks from the approved opening mock. Mounting with active=true launches once. */
export function YearWrappedFireworks({ active }: { active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;

    let w = 0;
    let h = 0;
    let raf = 0;
    let last = 0;
    let parts: Particle[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const burst = (x: number, y: number, count: number, palette: string[], power = 1) => {
      for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const speed = (84 + Math.random() * 320) * power;
        const ttl = 0.82 + Math.random() * 1.05;
        parts.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          ttl,
          life: ttl,
          size: 1.25 + Math.random() * 2.15,
          color: palette[i % palette.length],
        });
      }
    };

    const tick = (now: number) => {
      raf = 0;
      ctx.clearRect(0, 0, w, h);
      if (!last) last = now;
      const dt = Math.min((now - last) / 1000, 0.034);
      last = now;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.life -= dt;
        if (p.life <= 0) {
          parts.splice(i, 1);
          continue;
        }
        p.vx *= 0.985;
        p.vy = p.vy * 0.985 + 88 * dt;
        const px = p.x;
        const py = p.y;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const alpha = Math.max(0, p.life / p.ttl);
        ctx.globalAlpha = alpha * 0.15;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 2.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = p.size;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.globalAlpha = alpha * 0.86;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.62, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      if (parts.length) raf = requestAnimationFrame(tick);
      else last = 0;
    };

    resize();
    raf = requestAnimationFrame(tick);
    SHOTS.forEach(([fx, fy, count, paletteIndex, power, delay]) => {
      timers.push(
        setTimeout(() => burst(fx * w, fy * h, count, PALETTES[paletteIndex], power), delay)
      );
    });

    const onResize = () => resize();
    window.addEventListener("resize", onResize);

    return () => {
      timers.forEach(clearTimeout);
      if (raf) cancelAnimationFrame(raf);
      parts = [];
      ctx.clearRect(0, 0, w, h);
      window.removeEventListener("resize", onResize);
    };
  }, [active]);

  return <canvas ref={canvasRef} className="intro-fireworks" aria-hidden="true" />;
}
