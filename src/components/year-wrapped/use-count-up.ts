"use client";

import { useEffect, useState } from "react";

/**
 * Animate a number from zero to target when `start` becomes true.
 * Reduced-motion users see the final value immediately.
 */
export function useCountUp(
  target: number,
  start: boolean,
  opts?: { duration?: number; delay?: number }
): number {
  const duration = opts?.duration ?? 1250;
  const delay = opts?.delay ?? 0;
  const [value, setValue] = useState(0);

  useEffect(() => {
    if (!start) return;

    if (
      target === 0 ||
      typeof window === "undefined" ||
      typeof requestAnimationFrame === "undefined"
    ) {
      const raf = requestAnimationFrame(() => setValue(target));
      return () => cancelAnimationFrame(raf);
    }

    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      const raf = requestAnimationFrame(() => setValue(target));
      return () => cancelAnimationFrame(raf);
    }

    let raf = 0;
    let first = true;
    let startAt = 0;
    const tick = (now: number) => {
      if (first) {
        first = false;
        setValue(0);
        startAt = now + delay;
      }
      if (now < startAt) {
        raf = requestAnimationFrame(tick);
        return;
      }
      const t = Math.min((now - startAt) / duration, 1);
      const eased = t >= 1 ? 1 : 1 - Math.pow(2, -10 * t);
      setValue(Math.round(target * eased));
      if (t < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        setValue(target);
      }
    };
    raf = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(raf);
    };
  }, [target, start, duration, delay]);

  return start ? value : 0;
}
