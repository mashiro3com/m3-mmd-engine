/** VMD のベジェ補間。制御点は 0..127 の整数を 127 で割った値。x(s)=t となる s を二分探索して y(s) を返す。 */
export function bezierInterp(x1: number, y1: number, x2: number, y2: number, t: number): number {
  if (x1 === y1 && x2 === y2) return t; // 線形
  let lo = 0, hi = 1, s = t;
  for (let i = 0; i < 14; i++) {
    const u = 1 - s;
    const x = 3 * u * u * s * x1 + 3 * u * s * s * x2 + s * s * s;
    if (x < t) lo = s; else hi = s;
    s = (lo + hi) * 0.5;
  }
  const u = 1 - s;
  return 3 * u * u * s * y1 + 3 * u * s * s * y2 + s * s * s;
}
