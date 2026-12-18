/**
 * Frame-rate independent exponential smoothing (PLAN.md §3, §4):
 *
 *   x ← x + (target − x) · (1 − e^(−dt / τ))
 *
 * First-order low-pass with time constant τ (seconds): after dt = τ the value has covered
 * 1 − 1/e ≈ 63% of the remaining distance, and the result is identical for any step size.
 */

/** Advance `current` toward `target` by one step of `dtSeconds` with exponential time constant `tauSeconds`. */
export function damp(current: number, target: number, dtSeconds: number, tauSeconds: number): number {
  if (tauSeconds <= 0) return target
  return current + (target - current) * (1 - Math.exp(-dtSeconds / tauSeconds))
}
