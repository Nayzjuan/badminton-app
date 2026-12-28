// ============================================================
// PIN generation — shared, cryptographically-secure 4-digit PIN
// ============================================================
// Used for reconnect-by-(name + PIN). Centralised so OAuth signups,
// PIN resets, and anonymous registration mint PINs identically.
// Web Crypto (crypto.getRandomValues) is available in both the Node
// runtime and the browser, so this is safe to import from either.
// ============================================================

const PIN_MIN = 1000;
const PIN_RANGE = 9000;
// Largest multiple of PIN_RANGE that fits in a uint32. Values at/above this
// would bias the low end of the range (2^32 % 9000 = 5296), so reject them and
// draw again instead of taking a plain modulo.
const REJECTION_LIMIT = Math.floor(0x1_0000_0000 / PIN_RANGE) * PIN_RANGE;

/** Returns a uniformly random 4-digit PIN in the range 1000–9999. */
export function generatePin(): string {
  const arr = new Uint32Array(1);
  let value: number;
  do {
    crypto.getRandomValues(arr);
    value = arr[0];
  } while (value >= REJECTION_LIMIT);
  return String(PIN_MIN + (value % PIN_RANGE));
}
