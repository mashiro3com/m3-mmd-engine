export const STAGE_WGSL = /* wgsl */ `
struct Beam { pos: vec4f, dir: vec4f, color: vec4f };   // pos.w = tan(半角), dir.w = 長さ, color.w = 強さ
struct S {
  viewProj: mat4x4f,
  eye: vec4f,
  t: vec4f,        // 時間, ビート, 低音, 音量
  fl: vec4f,       // 床の映り込みの強さ, ぼかし, LED の脈動, 霞
  scrInfo: vec4f,  // 映像面の明るさ, 左に動画あり, 中央に動画あり, 右に動画あり
  pal: array<vec4f, 4>,
  right: vec4f,
  up: vec4f,
  info: vec4f,     // 反射テクスチャの幅, 高さ, ビーム数, 粒子数
  scr: array<vec4f, 12>,  // 映像面 3 枚 × (中心xyz+幅, 右軸xyz+高さ, 上軸xyz, 動画の切り出し: uc,us,vc,vs)
  lightVP: mat4x4f,       // モデルの影(シャドウマップ)の行列
  shadowP: vec4f,         // 影の濃さ(0..1), シャドウマップの大きさ, 有効(1/0)
  beams: array<Beam, 48>,
};
@group(0) @binding(0) var<uniform> s: S;
@group(0) @binding(1) var reflTex: texture_2d<f32>;
@group(0) @binding(2) var linSmp: sampler;
@group(0) @binding(3) var videoL: texture_external;
@group(0) @binding(4) var<storage, read> parts: array<vec4f>;
@group(0) @binding(5) var videoC: texture_external;
@group(0) @binding(6) var videoR: texture_external;
@group(0) @binding(7) var shadowMap: texture_depth_2d;
@group(0) @binding(8) var shadowSmp: sampler_comparison;

struct Mat { base: vec4f, emis: vec4f, mr: vec4f };      // emis.w = 種別(0 小道具,1 LED,2 床,3 映像面,4 黒幕), mr.z = パレット番号
@group(1) @binding(0) var<uniform> mat: Mat;


// NaN/Inf を 0 に置き換える。コンパイラの最適化で消えないよう、ビット列で判定する。
fn clean3(c: vec3f) -> vec3f {
  let bx = bitcast<vec3u>(c) & vec3u(0x7fffffffu);
  return select(c, vec3f(0.0), bx >= vec3u(0x7f800000u));
}

fn hash21(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }

fn palette(i: u32) -> vec3f { return s.pal[i & 3u].rgb; }

fn spotAmount(b: Beam, wp: vec3f) -> f32 {
  let d = wp - b.pos.xyz;
  let dist = max(length(d), 0.001);
  let ca = dot(d / dist, b.dir.xyz);
  let cosOuter = inverseSqrt(1.0 + b.pos.w * b.pos.w);
  let cone = smoothstep(cosOuter, mix(cosOuter, 1.0, 0.55), ca);
  return cone * b.color.w / (1.0 + dist * dist * 0.0008);
}

// ---------------- 静的メッシュ ----------------
struct MVin { @location(0) pos: vec3f, @location(1) n: vec3f };
struct MVout { @builtin(position) clip: vec4f, @location(0) wp: vec3f, @location(1) n: vec3f };

@vertex fn vs_mesh(i: MVin) -> MVout {
  var o: MVout;
  o.clip = s.viewProj * vec4f(i.pos, 1.0);
  o.wp = i.pos;
  o.n = i.n;
  return o;
}

@fragment fn fs_mesh(v: MVout) -> @location(0) vec4f {
  let kind = mat.emis.w;
  let vd = normalize(s.eye.xyz - v.wp);

  if (kind > 6.5) {                       // サイバーな壁: グリッド・データの帯・光の走りを生成する(動画なし)
    let p = v.wp.xy / 12.5;                // メートル単位
    let t = s.t.x;
    var col = mix(vec3f(0.004, 0.008, 0.03), vec3f(0.02, 0.035, 0.11), clamp(p.y / 14.0, 0.0, 1.0));
    // グリッド: 2m ごとの発光ライン。セルごとに別の速さで脈動し、ビートで明るくなる
    let g2 = abs(fract(p / 2.0 - 0.5) - 0.5) * 2.0;
    let lineMajor = 1.0 - smoothstep(0.0, 0.03, min(g2.x, g2.y));
    let g05 = abs(fract(p / 0.5 - 0.5) - 0.5) * 2.0;
    let lineMinor = 1.0 - smoothstep(0.0, 0.05, min(g05.x, g05.y));
    let cell = floor(p / 2.0);
    let h = hash21(cell);
    let pulse = smoothstep(0.8, 1.0, sin(t * (0.5 + h * 1.5) + h * 40.0 + cell.x * 0.4) * 0.5 + 0.5);
    col += palette(u32(h * 4.0)) * lineMajor * (0.3 + 1.7 * pulse + 0.9 * s.t.y);
    col += palette(0u) * lineMinor * 0.045;
    // データの帯: 0.5m の行ごとに、流れる短い発光バー
    let row = floor(p.y * 2.0);
    let bh = hash21(vec2f(row, 7.0));
    let rf = fract(p.y * 2.0);
    let inBar = step(0.25, rf) * step(rf, 0.62) * step(0.8, bh);
    let win = step(fract(p.x / 26.0 + t * 0.02 * (1.0 + bh * 2.0) + bh * 3.0), 0.08 + 0.25 * hash21(vec2f(row, 3.0)));
    col += palette(u32(bh * 7.0)) * inBar * win * (0.7 + 0.9 * s.t.y);
    // ゆっくり上下する走査線
    col += palette(1u) * exp(-abs(p.y - fract(t * 0.045) * 18.0) * 1.6) * 0.14;
    return vec4f(clean3(col), 1.0);
  }

  if (kind > 3.5) {                       // 黒幕: ほぼ真っ黒、上部にうっすら色
    let h = clamp(v.wp.y / 200.0, 0.0, 1.0);
    return vec4f(palette(0u) * 0.004 * h + vec3f(0.002, 0.002, 0.003), 1.0);
  }

  if (kind > 2.5) {                       // 映像面(背景動画)。面ごとの座標系で UV を作る
    let idx = u32(mat.mr.z);
    let c0 = s.scr[idx * 4u];
    let c1 = s.scr[idx * 4u + 1u];
    let c2 = s.scr[idx * 4u + 2u];
    let c3 = s.scr[idx * 4u + 3u];
    let rel = v.wp - c0.xyz;
    var uv = vec2f(dot(rel, c1.xyz) / c0.w + 0.5, 0.5 - dot(rel, c2.xyz) / c1.w);
    // 動画の縦横比を保ったまま、面に合わせて切り出す(縦長の面で動画が潰れないように)
    uv = vec2f(c3.x + (uv.x - 0.5) * c3.y, c3.z + (uv.y - 0.5) * c3.w);
    uv = clamp(uv, vec2f(0.001), vec2f(0.999));
    var c = vec3f(0.0);
    var has = 0.0;
    if (idx == 0u) { has = s.scrInfo.y; if (has > 0.5) { c = textureSampleBaseClampToEdge(videoL, linSmp, uv).rgb; } }
    else if (idx == 1u) { has = s.scrInfo.z; if (has > 0.5) { c = textureSampleBaseClampToEdge(videoC, linSmp, uv).rgb; } }
    else { has = s.scrInfo.w; if (has > 0.5) { c = textureSampleBaseClampToEdge(videoR, linSmp, uv).rgb; } }
    if (has < 0.5) { c = mix(palette(idx), palette(idx + 1u), uv.x) * (0.25 + 0.5 * uv.y); }
    c = c * s.scrInfo.x * (1.0 + 0.12 * s.t.y);
    // 白く飛ぶ場面でもキャラが埋もれないよう、明るい成分を滑らかに圧縮する
    let peak = max(c.r, max(c.g, c.b));
    c = c / (1.0 + max(peak - 0.75, 0.0) * 0.8);
    return vec4f(clean3(c), 1.0);
  }

  if (kind > 1.5) {                       // 鏡面の床
    let ndv = clamp(vd.y, 0.02, 1.0);
    let F = 0.05 + 0.95 * pow(1.0 - ndv, 5.0);
    let sp = s.viewProj * vec4f(v.wp, 1.0);
    var uv = vec2f(sp.x / sp.w * 0.5 + 0.5, 0.5 - sp.y / sp.w * 0.5);
    uv.x += sin(v.wp.z * 0.05 + s.t.x * 0.4) * 0.0006;
    let px = 1.0 / s.info.xy;
    let br = s.fl.y * (0.6 + 1.8 * (1.0 - ndv));
    var r = vec3f(0.0);
    var wsum = 0.0;
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        let w = exp(-f32(dx * dx + dy * dy) * 0.3);
        r += textureSampleLevel(reflTex, linSmp, uv + vec2f(f32(dx), f32(dy)) * px * br, 0.0).rgb * w;
        wsum += w;
      }
    }
    r = r / wsum;
    let dist = length(s.eye.xyz - v.wp);
    // モデルの影: 5x5 の PCF でやわらかく。シャドウマップの外・無効のときは影なし(lit=1)
    var lit = 1.0;
    if (s.shadowP.z > 0.5) {
      let lp = s.lightVP * vec4f(v.wp + vec3f(0.0, 0.08, 0.0), 1.0);
      let suv = vec2f(lp.x * 0.5 + 0.5, 0.5 - lp.y * 0.5);
      let texel = 1.0 / s.shadowP.y;
      var sum = 0.0;
      for (var yy = -2; yy <= 2; yy++) {
        for (var xx = -2; xx <= 2; xx++) {
          sum += textureSampleCompare(shadowMap, shadowSmp, suv + vec2f(f32(xx), f32(yy)) * texel * 1.5, lp.z - 0.0008);
        }
      }
      let inside = suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && lp.z < 1.0;
      lit = select(1.0, sum / 25.0, inside);
    }
    let shadowAmt = 1.0 - s.shadowP.x * (1.0 - lit);     // 1=日向, 小さいほど影
    // 床の下地には、頭上の照明のうっすらした光を足す(これが無いと暗すぎて影が見えない)
    var col = (mat.base.rgb * 0.4 + vec3f(0.0015, 0.002, 0.004) + (palette(1u) * 0.5 + vec3f(0.5)) * 0.014) * shadowAmt;
    col += r * s.fl.x * (0.16 + 0.84 * F) * (1.0 - 0.5 * smoothstep(80.0, 500.0, dist)) * mix(1.0, shadowAmt, 0.6);
    // ビームが床に落とす光だまり(重なっても白飛びしないよう、最後に飽和させる)
    var pool = vec3f(0.0);
    let nb = u32(s.info.z);
    for (var i = 0u; i < nb; i++) {
      let b = s.beams[i];
      if (b.dir.y < -0.05 && b.color.w > 0.02) {
        let tt = -b.pos.y / b.dir.y;
        if (tt > 0.0 && tt < b.dir.w * 1.3) {
          let hit = b.pos.xyz + b.dir.xyz * tt;
          let rad = max(tt * b.pos.w * 0.9, 2.0);
          let d2 = dot(v.wp - hit, v.wp - hit);
          pool += b.color.rgb * b.color.w * exp(-d2 / (rad * rad)) * 0.38 * (0.3 + 0.7 * ndv);
        }
      }
    }
    col += (vec3f(1.0) - exp(-pool * 1.3)) * 0.8 * shadowAmt;
    return vec4f(clean3(col), 1.0);
  }

  if (kind > 0.5) {                       // 発光ライン(パレット色に差し替え)
    let c = palette(u32(mat.mr.z)) * (1.0 + 1.8 * s.t.y + 0.8 * s.t.w) * mat.mr.w;   // mr.w: 明るさ(床のグリッド線は控えめ)
    return vec4f(c, 1.0);
  }

  // 小道具(トラス・器具・スピーカー): ビームの光を受ける
  let n = v.n / max(length(v.n), 1e-5);
  var col = mat.base.rgb * 0.035;
  let nb = u32(s.info.z);
  for (var i = 0u; i < nb; i++) {
    let b = s.beams[i];
    let sp = spotAmount(b, v.wp);
    if (sp > 0.001) {
      let L = normalize(b.pos.xyz - v.wp);
      let ndl = max(dot(n, L), 0.0);
      let h = normalize(L + vd);
      let spec = pow(max(dot(n, h), 0.0), mix(12.0, 90.0, 1.0 - mat.mr.y)) * (0.25 + mat.mr.x);
      col += b.color.rgb * sp * (mat.base.rgb * ndl * 1.4 + spec * 0.7);
    }
  }
  let rimBase = clamp(1.0 - dot(n, vd), 0.0, 1.0);   // 1 を超える誤差で pow(負数)=NaN にならないよう収める
  let rim = rimBase * rimBase * rimBase;
  col += palette(0u) * rim * 0.025 * (1.0 + s.t.w * 3.0);
  col += mat.emis.rgb;
  return vec4f(clean3(col), 1.0);
}

// ---------------- ビーム(光の円錐) ----------------
const SEG = 28u;
struct BOut { @builtin(position) clip: vec4f, @location(0) wp: vec3f, @location(1) nrm: vec3f, @location(2) t: f32, @location(3) idx: f32 };

@vertex fn vs_beam(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> BOut {
  var o: BOut;
  let b = s.beams[ii];
  if (b.color.w < 0.02) { o.clip = vec4f(2.0, 2.0, 2.0, 1.0); o.wp = vec3f(0.0); o.nrm = vec3f(0.0); o.t = 0.0; o.idx = 0.0; return o; }
  let seg = vi / 3u;
  let k = vi % 3u;
  var z = 1.0;
  var a = f32(seg) / f32(SEG) * 6.2831853;
  if (k == 2u) { a = f32(seg + 1u) / f32(SEG) * 6.2831853; }
  if (k == 0u) { z = 0.0; }
  let dir = b.dir.xyz;
  let up0 = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(dir.y) > 0.99);
  let ax = normalize(cross(up0, dir));
  let ay = cross(dir, ax);
  let rad = z * b.dir.w * b.pos.w;
  let ring = ax * cos(a) * rad + ay * sin(a) * rad;
  let p = b.pos.xyz + dir * (z * b.dir.w) + ring;
  o.clip = s.viewProj * vec4f(p, 1.0);
  o.wp = p;
  o.nrm = normalize(ax * cos(a) + ay * sin(a));
  o.t = z;
  o.idx = f32(ii);
  return o;
}

@fragment fn fs_beam(v: BOut) -> @location(0) vec4f {
  let b = s.beams[u32(v.idx)];
  let vd = normalize(s.eye.xyz - v.wp);
  let edge = pow(clamp(abs(dot(v.nrm / max(length(v.nrm), 1e-5), vd)), 0.0, 1.0), 1.4);
  let along = pow(clamp(1.0 - v.t, 0.0, 1.0), 0.65);
  let nearFade = smoothstep(4.0, 40.0, length(s.eye.xyz - v.wp));
  let I = b.color.w * edge * along * nearFade * 0.15 * s.fl.w;
  return vec4f(clean3(b.color.rgb * I), 1.0);
}

// ---------------- フレア(星形の光芒) ----------------
struct FOut { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) col: vec3f };
fn quadCorner(vi: u32) -> vec2f {
  var q = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
  return q[vi];
}

@vertex fn vs_flare(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> FOut {
  var o: FOut;
  let b = s.beams[ii];
  let c = b.pos.xyz;
  let toEye = s.eye.xyz - c;
  let dist = max(length(toEye), 1.0);
  let facing = pow(clamp(dot(b.dir.xyz, toEye / dist), 0.0, 1.0), 6.0);
  let power = b.color.w * (0.1 + 1.5 * facing);
  if (b.color.w < 0.02 || power < 0.03) { o.clip = vec4f(2.0, 2.0, 2.0, 1.0); o.uv = vec2f(0.0); o.col = vec3f(0.0); return o; }
  let q = quadCorner(vi);
  let size = dist * (0.035 + 0.075 * facing);
  let p = c + (s.right.xyz * q.x + s.up.xyz * q.y) * size;
  o.clip = s.viewProj * vec4f(p, 1.0);
  o.uv = q;
  o.col = mix(b.color.rgb, vec3f(1.0), 0.35) * power;
  return o;
}

@fragment fn fs_flare(v: FOut) -> @location(0) vec4f {
  let r2 = dot(v.uv, v.uv);
  let core = exp(-r2 * 26.0);
  let halo = 1.0 / (1.0 + r2 * 60.0);
  let ax = abs(v.uv.x);
  let ay = abs(v.uv.y);
  let streakH = exp(-ay * 55.0) * exp(-ax * 2.4);
  let streakV = exp(-ax * 55.0) * exp(-ay * 2.4);
  let d1 = abs(v.uv.x + v.uv.y) * 0.7071;
  let d2 = abs(v.uv.x - v.uv.y) * 0.7071;
  let diag = (exp(-d1 * 70.0) + exp(-d2 * 70.0)) * exp(-sqrt(r2) * 3.0) * 0.45;
  let fade = smoothstep(1.0, 0.55, max(ax, ay));
  let I = (core * 1.6 + halo * 0.35 + (streakH + streakV) * 0.7 + diag) * fade;
  return vec4f(clean3(mix(v.col, vec3f(1.0), core * 0.6) * I), 1.0);
}

// ---------------- ボケの粒子 ----------------
struct POut { @builtin(position) clip: vec4f, @location(0) uv: vec2f, @location(1) col: vec4f };
@vertex fn vs_part(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> POut {
  var o: POut;
  let a = parts[ii * 2u];
  let b = parts[ii * 2u + 1u];
  let q = quadCorner(vi);
  let p = a.xyz + (s.right.xyz * q.x + s.up.xyz * q.y) * a.w;
  o.clip = s.viewProj * vec4f(p, 1.0);
  o.uv = q;
  o.col = b;
  return o;
}
@fragment fn fs_part(v: POut) -> @location(0) vec4f {
  let d = length(v.uv);
  if (d > 1.0) { discard; }
  let disc = smoothstep(1.0, 0.88, d);
  let ring = 0.45 + 0.55 * smoothstep(0.55, 0.95, d);
  return vec4f(clean3(v.col.rgb * v.col.a * disc * ring), 1.0);
}
`;
