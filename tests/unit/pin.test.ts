// ============================================================
// generatePin — uniform 4-digit generation with rejection sampling
// ============================================================
// A plain `uint32 % 9000` biases the low values slightly because 2^32 is not
// divisible by 9000. Values >= the largest multiple of 9000 below 2^32 must be
// rejected and redrawn; the remaining range maps uniformly to 1000–9999.
// ============================================================

import { describe, it, expect, vi, afterEach } from "vitest";
import { generatePin } from "@/lib/pin";

const LIMIT = Math.floor(0x1_0000_0000 / 9000) * 9000;

function stubCrypto(values: number[]) {
  let index = 0;
  const getRandomValues = vi.fn((arr: Uint32Array) => {
    arr[0] = values[Math.min(index, values.length - 1)];
    index++;
    return arr;
  });
  vi.stubGlobal("crypto", { getRandomValues });
  return getRandomValues;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("generatePin", () => {
  it("rejects a value at the rejection limit and redraws", () => {
    const getRandomValues = stubCrypto([LIMIT, 0]);
    expect(generatePin()).toBe("1000");
    expect(getRandomValues).toHaveBeenCalledTimes(2);
  });

  it("maps the top allowed value to 9999 without a redraw", () => {
    const getRandomValues = stubCrypto([LIMIT - 1]);
    expect(generatePin()).toBe("9999");
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  it("maps 0 and 8999 to the range endpoints", () => {
    stubCrypto([0]);
    expect(generatePin()).toBe("1000");
    vi.unstubAllGlobals();

    stubCrypto([8999]);
    expect(generatePin()).toBe("9999");
  });

  it("always returns a four-digit string in 1000–9999", () => {
    stubCrypto([LIMIT, LIMIT + 1000, 4500]);
    const pin = generatePin();
    expect(pin).toMatch(/^\d{4}$/);
    expect(Number(pin)).toBeGreaterThanOrEqual(1000);
    expect(Number(pin)).toBeLessThanOrEqual(9999);
    expect(pin).toBe("5500");
  });
});
