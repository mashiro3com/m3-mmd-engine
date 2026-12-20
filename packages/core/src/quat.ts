// クォータニオン(x,y,z,w)。配列+オフセット形式で割り当てを避ける。
type A = ArrayLike<number>;
type W = { [i: number]: number };

export function qSet(o: W, oo: number, x: number, y: number, z: number, w: number): void {
  o[oo] = x; o[oo + 1] = y; o[oo + 2] = z; o[oo + 3] = w;
}
export function qIdentity(o: W, oo: number): void {
  qSet(o, oo, 0, 0, 0, 1);
}
export function qCopy(o: W, oo: number, a: A, ao: number): void {
  o[oo] = a[ao]!; o[oo + 1] = a[ao + 1]!; o[oo + 2] = a[ao + 2]!; o[oo + 3] = a[ao + 3]!;
}

/** o = a * b (b を先に適用)。o は a/b と同じ配列・位置でも可。 */
export function qMul(o: W, oo: number, a: A, ao: number, b: A, bo: number): void {
  const ax = a[ao]!, ay = a[ao + 1]!, az = a[ao + 2]!, aw = a[ao + 3]!;
  const bx = b[bo]!, by = b[bo + 1]!, bz = b[bo + 2]!, bw = b[bo + 3]!;
  o[oo] = aw * bx + ax * bw + ay * bz - az * by;
  o[oo + 1] = aw * by - ax * bz + ay * bw + az * bx;
  o[oo + 2] = aw * bz + ax * by - ay * bx + az * bw;
  o[oo + 3] = aw * bw - ax * bx - ay * by - az * bz;
}

/** 単位クォータニオンの逆(共役)。 */
export function qConj(o: W, oo: number, a: A, ao: number): void {
  const x = a[ao]!, y = a[ao + 1]!, z = a[ao + 2]!, w = a[ao + 3]!;
  o[oo] = -x; o[oo + 1] = -y; o[oo + 2] = -z; o[oo + 3] = w;
}

export function qNormalize(o: W, oo: number): void {
  const l = Math.hypot(o[oo]!, o[oo + 1]!, o[oo + 2]!, o[oo + 3]!) || 1;
  o[oo] = o[oo]! / l; o[oo + 1] = o[oo + 1]! / l; o[oo + 2] = o[oo + 2]! / l; o[oo + 3] = o[oo + 3]! / l;
}

export function qFromAxisAngle(o: W, oo: number, x: number, y: number, z: number, angle: number): void {
  const s = Math.sin(angle * 0.5);
  qSet(o, oo, x * s, y * s, z * s, Math.cos(angle * 0.5));
}

/** 球面線形補間(最短経路)。 */
export function qSlerp(o: W, oo: number, a: A, ao: number, b: A, bo: number, t: number): void {
  const ax = a[ao]!, ay = a[ao + 1]!, az = a[ao + 2]!, aw = a[ao + 3]!;
  let bx = b[bo]!, by = b[bo + 1]!, bz = b[bo + 2]!, bw = b[bo + 3]!;
  let cos = ax * bx + ay * by + az * bz + aw * bw;
  if (cos < 0) { cos = -cos; bx = -bx; by = -by; bz = -bz; bw = -bw; }
  let s0: number, s1: number;
  if (cos > 0.9995) {
    s0 = 1 - t; s1 = t;
  } else {
    const th = Math.acos(cos), sin = Math.sin(th);
    s0 = Math.sin((1 - t) * th) / sin; s1 = Math.sin(t * th) / sin;
  }
  o[oo] = ax * s0 + bx * s1; o[oo + 1] = ay * s0 + by * s1;
  o[oo + 2] = az * s0 + bz * s1; o[oo + 3] = aw * s0 + bw * s1;
  qNormalize(o, oo);
}

/** v をクォータニオンで回転して o に書く(o は v と同じでも可)。 */
export function qRotate(o: W, oo: number, q: A, qo: number, vx: number, vy: number, vz: number): void {
  const x = q[qo]!, y = q[qo + 1]!, z = q[qo + 2]!, w = q[qo + 3]!;
  const tx = 2 * (y * vz - z * vy), ty = 2 * (z * vx - x * vz), tz = 2 * (x * vy - y * vx);
  o[oo] = vx + w * tx + (y * tz - z * ty);
  o[oo + 1] = vy + w * ty + (z * tx - x * tz);
  o[oo + 2] = vz + w * tz + (x * ty - y * tx);
}

/** 列優先 4x4 の回転+平行移動を書く。 */
export function mat4FromQuatTranslation(
  o: W, oo: number, q: A, qo: number, tx: number, ty: number, tz: number,
): void {
  const x = q[qo]!, y = q[qo + 1]!, z = q[qo + 2]!, w = q[qo + 3]!;
  const xx = x * x, yy = y * y, zz = z * z, xy = x * y, xz = x * z, yz = y * z, wx = w * x, wy = w * y, wz = w * z;
  o[oo] = 1 - 2 * (yy + zz); o[oo + 1] = 2 * (xy + wz); o[oo + 2] = 2 * (xz - wy); o[oo + 3] = 0;
  o[oo + 4] = 2 * (xy - wz); o[oo + 5] = 1 - 2 * (xx + zz); o[oo + 6] = 2 * (yz + wx); o[oo + 7] = 0;
  o[oo + 8] = 2 * (xz + wy); o[oo + 9] = 2 * (yz - wx); o[oo + 10] = 1 - 2 * (xx + yy); o[oo + 11] = 0;
  o[oo + 12] = tx; o[oo + 13] = ty; o[oo + 14] = tz; o[oo + 15] = 1;
}
