const FULLSCREEN = /* wgsl */ `
// NaN/Inf を 0 に置き換える。コンパイラの最適化で消えないよう、ビット列で判定する。
fn clean3(c: vec3f) -> vec3f {
  let bx = bitcast<vec3u>(c) & vec3u(0x7fffffffu);
  return select(c, vec3f(0.0), bx >= vec3u(0x7f800000u));
}

struct FsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> FsOut {
  var q = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  var o: FsOut;
  o.pos = vec4f(q[i], 0, 1);
  o.uv = vec2f((q[i].x + 1) * 0.5, 1 - (q[i].y + 1) * 0.5);
  return o;
}
`;

/** 深度からのスクリーン空間 AO(法線は深度から再構成)。出力は 1=遮蔽なし */
export const SSAO_WGSL = FULLSCREEN + /* wgsl */ `
struct P {
  proj: vec4f,   // p00, p11, near, far
  ao: vec4f,     // radius, intensity, bias, 0
  size: vec4f,   // w, h, 1/w, 1/h
};
@group(0) @binding(0) var depthTex: texture_depth_2d;
@group(0) @binding(1) var<uniform> p: P;

fn viewZ(d: f32) -> f32 { return p.proj.z * p.proj.w / (p.proj.w - d * (p.proj.w - p.proj.z)); }

fn viewPos(px: vec2i) -> vec3f {
  let c = clamp(px, vec2i(0), vec2i(p.size.xy) - vec2i(1));
  let d = textureLoad(depthTex, c, 0);
  let z = viewZ(d);
  let ndc = vec2f((f32(c.x) + 0.5) * p.size.z * 2.0 - 1.0, 1.0 - (f32(c.y) + 0.5) * p.size.w * 2.0);
  return vec3f(ndc.x * z / p.proj.x, ndc.y * z / p.proj.y, z);
}

fn ign(px: vec2f) -> f32 {
  return fract(52.9829189 * fract(dot(px, vec2f(0.06711056, 0.00583715))));
}

@fragment fn fs(v: FsOut) -> @location(0) f32 {
  let px = vec2i(v.pos.xy);
  let d0 = textureLoad(depthTex, px, 0);
  if (d0 >= 1.0) { return 1.0; }
  let pos = viewPos(px);
  // 法線: 手前側の隣接差分を採用
  let r = viewPos(px + vec2i(1, 0));
  let l = viewPos(px + vec2i(-1, 0));
  let u = viewPos(px + vec2i(0, -1));
  let dn = viewPos(px + vec2i(0, 1));
  var ddx = r - pos;
  if (abs(l.z - pos.z) < abs(r.z - pos.z)) { ddx = pos - l; }
  var ddy = u - pos;
  if (abs(dn.z - pos.z) < abs(u.z - pos.z)) { ddy = pos - dn; }
  let n = normalize(cross(ddy, ddx));

  let radius = p.ao.x;
  let bias = p.ao.z;
  let ang = ign(v.pos.xy) * 6.2831853;
  let t0 = normalize(select(vec3f(1, 0, 0), vec3f(0, 1, 0), abs(n.x) > 0.9));
  let tx = normalize(cross(t0, n));
  let ty = cross(n, tx);

  var occ = 0.0;
  const N = 14;
  for (var i = 0; i < N; i++) {
    let fi = (f32(i) + 0.5) / f32(N);
    let a = ang + f32(i) * 2.399963;
    let rr = sqrt(fi);
    let hz = sqrt(1.0 - fi);                      // 半球(法線側)に偏らせる
    let dir = tx * (cos(a) * rr) + ty * (sin(a) * rr) + n * hz;
    let scale = mix(0.15, 1.0, fi * fi);
    let sp = pos + dir * radius * scale;
    if (sp.z <= 0.01) { continue; }
    let ndc = vec2f(sp.x * p.proj.x / sp.z, sp.y * p.proj.y / sp.z);
    let spx = vec2i(vec2f((ndc.x * 0.5 + 0.5) * p.size.x, (0.5 - ndc.y * 0.5) * p.size.y));
    let sz = viewPos(spx).z;
    let diff = sp.z - sz;                         // 正: サンプル点の手前に遮蔽物
    let range = smoothstep(0.0, 1.0, radius / max(abs(pos.z - sz), 1e-4));
    if (diff > bias) { occ += range; }
  }
  let ao = 1.0 - (occ / f32(N)) * p.ao.y;
  return clamp(ao, 0.0, 1.0);
}
`;

/** 深度考慮の 9 タップブラー(方向は dir) */
export const AO_BLUR_WGSL = FULLSCREEN + /* wgsl */ `
struct B { dir: vec4f, proj: vec4f };  // dir.xy = 方向(画素)
@group(0) @binding(0) var aoTex: texture_2d<f32>;
@group(0) @binding(1) var depthTex: texture_depth_2d;
@group(0) @binding(2) var<uniform> b: B;
fn lin(d: f32) -> f32 { return b.proj.z * b.proj.w / (b.proj.w - d * (b.proj.w - b.proj.z)); }
@fragment fn fs(v: FsOut) -> @location(0) f32 {
  let px = vec2i(v.pos.xy);
  let dims = vec2i(textureDimensions(aoTex));
  let zc = lin(textureLoad(depthTex, px, 0));
  var sum = 0.0;
  var wsum = 0.0;
  for (var i = -4; i <= 4; i++) {
    let q = clamp(px + vec2i(vec2f(b.dir.xy) * f32(i)), vec2i(0), dims - vec2i(1));
    let z = lin(textureLoad(depthTex, q, 0));
    let w = exp(-abs(z - zc) * 4.0) * exp(-f32(i * i) / 18.0);
    sum += textureLoad(aoTex, q, 0).r * w;
    wsum += w;
  }
  return sum / max(wsum, 1e-4);
}
`;

export const BLOOM_WGSL = FULLSCREEN + /* wgsl */ `
struct U { a: vec4f, b: vec4f };  // a: threshold, knee, intensity(未使用), 0 / b: 1/srcW, 1/srcH, 0, 0
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var<uniform> u: U;

// 明るい部分だけ取り出す(ソフトニー)+ 初段のダウンサンプル
@fragment fn fs_prefilter(v: FsOut) -> @location(0) vec4f {
  let t = u.b.xy;
  var c = clean3(textureSample(src, smp, v.uv + t * vec2f(-0.5, -0.5)).rgb)
        + clean3(textureSample(src, smp, v.uv + t * vec2f(0.5, -0.5)).rgb)
        + clean3(textureSample(src, smp, v.uv + t * vec2f(-0.5, 0.5)).rgb)
        + clean3(textureSample(src, smp, v.uv + t * vec2f(0.5, 0.5)).rgb);
  c = c * 0.25;
  let br = max(max(c.r, c.g), c.b);
  let knee = max(u.a.y, 1e-4);
  var soft = clamp(br - u.a.x + knee, 0.0, 2.0 * knee);
  soft = soft * soft / (4.0 * knee);
  let contrib = max(soft, br - u.a.x) / max(br, 1e-4);
  return vec4f(c * contrib, 1.0);
}
@fragment fn fs_down(v: FsOut) -> @location(0) vec4f {
  let t = u.b.xy;
  let c = textureSample(src, smp, v.uv + t * vec2f(-1.0, -1.0)).rgb
        + textureSample(src, smp, v.uv + t * vec2f(1.0, -1.0)).rgb
        + textureSample(src, smp, v.uv + t * vec2f(-1.0, 1.0)).rgb
        + textureSample(src, smp, v.uv + t * vec2f(1.0, 1.0)).rgb
        + textureSample(src, smp, v.uv).rgb * 2.0;
  return vec4f(c / 6.0, 1.0);
}
// テントフィルタでアップサンプル(加算ブレンドで上位レベルへ)
@fragment fn fs_up(v: FsOut) -> @location(0) vec4f {
  let t = u.b.xy;
  var c = textureSample(src, smp, v.uv).rgb * 4.0;
  c += textureSample(src, smp, v.uv + t * vec2f(-1.0, 0.0)).rgb * 2.0;
  c += textureSample(src, smp, v.uv + t * vec2f(1.0, 0.0)).rgb * 2.0;
  c += textureSample(src, smp, v.uv + t * vec2f(0.0, -1.0)).rgb * 2.0;
  c += textureSample(src, smp, v.uv + t * vec2f(0.0, 1.0)).rgb * 2.0;
  c += textureSample(src, smp, v.uv + t * vec2f(-1.0, -1.0)).rgb;
  c += textureSample(src, smp, v.uv + t * vec2f(1.0, -1.0)).rgb;
  c += textureSample(src, smp, v.uv + t * vec2f(-1.0, 1.0)).rgb;
  c += textureSample(src, smp, v.uv + t * vec2f(1.0, 1.0)).rgb;
  return vec4f(c / 16.0, 1.0);
}
`;

export const COMPOSITE_WGSL = FULLSCREEN + /* wgsl */ `
struct C {
  a: vec4f,   // exposure, bloomIntensity, tonemap(0 none,1 neutral), saturation
  b: vec4f,   // contrast, vignette, grain, time
  size: vec4f, // w, h, 0, 0
  bgTop: vec4f,
  bgBottom: vec4f,
};
@group(0) @binding(0) var hdr: texture_2d<f32>;
@group(0) @binding(1) var bloom: texture_2d<f32>;
@group(0) @binding(2) var smp: sampler;
@group(0) @binding(3) var<uniform> c: C;

fn neutral(color_in: vec3f) -> vec3f {
  let startCompression = 0.8 - 0.04;
  let desaturation = 0.15;
  var color = color_in;
  let x = min(color.r, min(color.g, color.b));
  let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
  color -= vec3f(offset);
  let peak = max(color.r, max(color.g, color.b));
  if (peak < startCompression) { return color; }
  let d = 1.0 - startCompression;
  let newPeak = 1.0 - d * d / (peak + d - startCompression);
  color *= newPeak / peak;
  let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
  return mix(color, vec3f(newPeak), g);
}
fn hash(p: vec2f) -> f32 {
  return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453);
}

@fragment fn fs(v: FsOut) -> @location(0) vec4f {
  // シーンは事前乗算済み(rgb は alpha で重み付け済み)。背景は後から敷く
  let sc0 = textureSample(hdr, smp, v.uv);
  let sc = vec4f(clean3(sc0.rgb), clamp(sc0.a, 0.0, 1.0));
  let bg = mix(c.bgTop.rgb, c.bgBottom.rgb, v.uv.y);
  var col = sc.rgb + bg * (1.0 - sc.a);
  col += clean3(textureSample(bloom, smp, v.uv).rgb) * c.a.y;
  col *= c.a.x;
  if (c.a.z > 0.5) { col = neutral(col); }
  else { col = clamp(col, vec3f(0), vec3f(1)); }
  let luma = dot(col, vec3f(0.2126, 0.7152, 0.0722));
  col = mix(vec3f(luma), col, c.a.w);                     // 彩度
  col = (col - vec3f(0.5)) * c.b.x + vec3f(0.5);          // コントラスト
  let q = v.uv - vec2f(0.5);
  col *= 1.0 - c.b.y * smoothstep(0.25, 0.85, dot(q, q) * 2.0);   // ビネット
  col += (hash(v.pos.xy + c.b.w) - 0.5) * c.b.z;          // グレイン/ディザ
  return vec4f(clamp(col, vec3f(0), vec3f(1)), 1.0);
}
`;
