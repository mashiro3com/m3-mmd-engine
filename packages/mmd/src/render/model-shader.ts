export const MODEL_WGSL = /* wgsl */ `
struct Frame {
  viewProj: mat4x4f,
  lightViewProj: mat4x4f,
  lightDir: vec4f,   // 光が進む向き
  eye: vec4f,
  viewport: vec4f,   // x,y: 画素数, z: 輪郭線の太さ(px), w: 影の有効(1/0)
  light0: vec4f,     // x: 半球環境光, y: キー, z: リム, w: スペキュラ倍率
  light1: vec4f,     // x: トゥーン強度, y: AO 強度, z: 明るさ, w: -
  sky: vec4f,
  ground: vec4f,
  rimA: vec4f,       // ステージの色付きライト A: 光の来る向き(xyz), 強さ(w)
  rimAc: vec4f,
  rimB: vec4f,
  rimBc: vec4f,
  light2: vec4f,     // x: 質感(物理ベース)の強さ
};
struct Material {
  diffuse: vec4f,
  ambient: vec4f,
  specular: vec4f,    // rgb, power
  flags: vec4f,       // x: hasTex, y: hasToon, z: sphereMode, w: hasSphere
  edgeColor: vec4f,
  edgeParams: vec4f,  // x: edgeSize, y: receiveShadow, z: 顔, w: 質感の種類(0=なし 1=肌 2=布 3=サテン 4=艶物 5=金属 6=髪 7=目)
  pbr: vec4f,         // 粗さ, 反射の強さ, 生地のツヤ(シーン), 凹凸の強さ
  pbr2: vec4f,        // 皮下散乱, 凹凸の細かさ, 金属度, 生地の濃淡(micro)
};
@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> bones: array<mat4x4f>;
@group(0) @binding(2) var<storage, read> morphDelta: array<vec4f>;
@group(0) @binding(3) var<storage, read> boneQuat: array<vec4f>;
@group(0) @binding(4) var<storage, read> sdefData: array<vec4f>;   // 頂点ごとに c, r0, r1
@group(0) @binding(5) var shadowMap: texture_depth_2d;
@group(0) @binding(6) var shadowSmp: sampler_comparison;
@group(0) @binding(7) var aoTex: texture_2d<f32>;
@group(1) @binding(0) var<uniform> mat: Material;
@group(1) @binding(1) var smp: sampler;
@group(1) @binding(2) var baseTex: texture_2d<f32>;
@group(1) @binding(3) var toonTex: texture_2d<f32>;
@group(1) @binding(4) var sphereTex: texture_2d<f32>;

struct VsIn {
  @location(0) pos: vec3f,
  @location(1) normal: vec3f,
  @location(2) uv: vec2f,
  @location(3) boneIdx: vec4u,
  @location(4) boneW: vec4f,
  @location(5) sdefIdx: u32,
  @location(6) edgeScale: f32,
  @location(7) legMask: f32,
};
struct Skinned { pos: vec3f, normal: vec3f };


// NaN/Inf を 0 に置き換える。コンパイラの最適化で消えないよう、ビット列で判定する。
fn clean3(c: vec3f) -> vec3f {
  let bx = bitcast<vec3u>(c) & vec3u(0x7fffffffu);
  return select(c, vec3f(0.0), bx >= vec3u(0x7f800000u));
}

fn quatRotate(q: vec4f, v: vec3f) -> vec3f {
  return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
}

fn skinVertex(i: VsIn, vid: u32) -> Skinned {
  let p = i.pos + morphDelta[vid].xyz;
  var o: Skinned;
  if (i.sdefIdx != 0xFFFFFFFFu) {
    // SDEF: 球面変形。2 本のボーン回転を補間して中心 c まわりに回す
    let b0 = i.boneIdx.x;
    let b1 = i.boneIdx.y;
    let w0 = i.boneW.x;
    let w1 = 1.0 - w0;
    let c = sdefData[i.sdefIdx * 3u].xyz;
    let r0 = sdefData[i.sdefIdx * 3u + 1u].xyz;
    let r1 = sdefData[i.sdefIdx * 3u + 2u].xyz;
    let rw = r0 * w0 + r1 * w1;
    let cr0 = (c + (c + r0 - rw)) * 0.5;
    let cr1 = (c + (c + r1 - rw)) * 0.5;
    var q0 = boneQuat[b0];
    var q1 = boneQuat[b1];
    if (dot(q0, q1) < 0.0) { q1 = -q1; }
    let q = normalize(q0 * w0 + q1 * w1);
    o.pos = quatRotate(q, p - c) + (bones[b0] * vec4f(cr0, 1.0)).xyz * w0 + (bones[b1] * vec4f(cr1, 1.0)).xyz * w1;
    o.normal = quatRotate(q, i.normal);
  } else {
    let m = bones[i.boneIdx.x] * i.boneW.x + bones[i.boneIdx.y] * i.boneW.y
          + bones[i.boneIdx.z] * i.boneW.z + bones[i.boneIdx.w] * i.boneW.w;
    o.pos = (m * vec4f(p, 1.0)).xyz;
    o.normal = (m * vec4f(i.normal, 0.0)).xyz;
  }
  return o;
}

struct VsOut {
  @builtin(position) clip: vec4f,
  @location(0) normal: vec3f,
  @location(1) uv: vec2f,
  @location(2) worldPos: vec3f,
  @location(3) legMask: f32,
};

@vertex fn vs(i: VsIn, @builtin(vertex_index) vid: u32) -> VsOut {
  let s = skinVertex(i, vid);
  var o: VsOut;
  o.clip = frame.viewProj * vec4f(s.pos, 1.0);
  o.normal = s.normal;
  o.uv = i.uv;
  o.worldPos = s.pos;
  o.legMask = i.legMask;
  return o;
}

fn shadowFactor(wp: vec3f, n: vec3f) -> f32 {
  if (frame.viewport.w < 0.5) { return 1.0; }
  let lp = frame.lightViewProj * vec4f(wp + n * 0.12, 1.0);
  let uv = vec2f(lp.x * 0.5 + 0.5, 0.5 - lp.y * 0.5);
  let texel = 1.0 / 2048.0;
  var sum = 0.0;
  for (var y = -1; y <= 1; y++) {
    for (var x = -1; x <= 1; x++) {
      sum += textureSampleCompare(shadowMap, shadowSmp, uv + vec2f(f32(x), f32(y)) * texel, lp.z - 0.0006);
    }
  }
  let inside = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0 && lp.z <= 1.0;
  return select(1.0, sum / 9.0, inside);
}

// ---------------- 質感(物理ベース)の部品 ----------------
fn hash2(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(127.1, 311.7))) * 43758.5453); }
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash2(i), hash2(i + vec2f(1.0, 0.0)), u.x), mix(hash2(i + vec2f(0.0, 1.0)), hash2(i + vec2f(1.0, 1.0)), u.x), u.y);
}
// 微細な高さ場。布は平織り(経糸と緯糸が交互に浮き沈みする)、肌は毛穴の細かいノイズ、金属は一方向のヘアライン
fn heightField(kind: u32, p: vec2f, leg: f32) -> f32 {
  if (kind == 1u) { return vnoise(p) * 0.7 + vnoise(p * 2.7) * 0.3; }
  if (kind == 2u || kind == 3u) {
    let w = 0.5 + 0.5 * sin(6.2832 * p.x) * sin(6.2832 * p.y);
    let fine = vnoise(p * 6.0);
    let satin = vnoise(p * 1.6);             // サテンはなだらか(細かい凹凸がハイライトを点々と光らせるのを避ける)
    return mix(w * 0.8 + fine * 0.2, satin, leg);
  }
  if (kind == 5u) { return vnoise(vec2f(p.x * 0.15, p.y * 6.0)); }
  return vnoise(p * 0.7);
}
fn pow5(x: f32) -> f32 { let y = clamp(x, 0.0, 1.0); let y2 = y * y; return y2 * y2 * y; }

// GGX 鏡面(D・F・可視性)× n·l。f0 は反射率(非金属 0.04、金属はベースカラー)
fn ggx(n: vec3f, vv: vec3f, L: vec3f, rough: f32, f0: vec3f) -> vec3f {
  let hv = L + vv;
  let h = hv / max(length(hv), 1e-6);
  let ndl = max(dot(n, L), 0.0);
  let ndv = max(dot(n, vv), 1e-3);
  let ndh = max(dot(n, h), 0.0);
  let vdh = max(dot(vv, h), 0.0);
  let r = max(rough, 0.04);
  let a = r * r;
  let a2 = a * a;
  let dd = ndh * ndh * (a2 - 1.0) + 1.0;
  let D = a2 / (3.14159265 * dd * dd);
  let F = f0 + (vec3f(1.0) - f0) * pow5(1.0 - vdh);
  let k = (r + 1.0) * (r + 1.0) / 8.0;
  let vis = 0.25 / max((ndl * (1.0 - k) + k) * (ndv * (1.0 - k) + k), 1e-3);
  return D * F * vis * ndl;
}

// 擬似的な環境光: 空・地面のグラデーションに、ステージの色付きライトとキーライトを光源として写す
fn envLight(d: vec3f, rough: f32, l: vec3f) -> vec3f {
  var c = mix(frame.ground.rgb * 0.5, frame.sky.rgb, d.y * 0.5 + 0.5) * (0.04 + frame.light0.x * 1.5);
  let e = mix(48.0, 3.0, rough);
  c += frame.rimAc.rgb * frame.rimA.w * pow(max(dot(d, frame.rimA.xyz), 0.0), e) * 1.6;
  c += frame.rimBc.rgb * frame.rimB.w * pow(max(dot(d, frame.rimB.xyz), 0.0), e) * 1.6;
  c += vec3f(1.0) * frame.light0.y * pow(max(dot(d, l), 0.0), mix(90.0, 5.0, rough)) * 1.2;
  return c;
}

@fragment fn fs(v: VsOut) -> @location(0) vec4f {
  // 微分(dpdx など)は、discard より前・一様な制御フローで取る
  let kind = u32(mat.edgeParams.w + 0.5);
  let pbrK = frame.light2.x;
  var dhx = 0.0;
  var dhy = 0.0;
  var bumpFade = 0.0;
  let dpx = dpdx(v.worldPos);
  let dpy = dpdy(v.worldPos);
  // 生地の濃淡: 織り目の高さ場を、光を曲げずに「明るさの揺れ」として使う。
  // 織り目が 1 画素に入りきらなくなる遠景では、振幅を自動で 0 にする(縞・点・ちらつきが出ない)
  var microMod = 0.0;
  if (kind != 0u && pbrK > 0.001 && mat.pbr2.w > 0.0) {
    let muv = v.uv * mat.pbr2.y;
    let mh = heightField(kind, muv, v.legMask) - 0.5;
    let mcyc = length(fwidth(muv));
    microMod = mh * mat.pbr2.w * (1.0 - v.legMask) * (1.0 - smoothstep(0.08, 0.26, mcyc)) * pbrK;
  }
  if (kind != 0u && pbrK > 0.001 && mat.pbr.w > 0.0) {
    let puv = v.uv * mat.pbr2.y;
    let hgt = heightField(kind, puv, v.legMask);
    dhx = dpdx(hgt);
    dhy = dpdy(hgt);
    // 1 画素に凹凸が何周も入る遠景ではフェードアウトさせる(ちらつき防止)
    let cyc = length(fwidth(puv));
    bumpFade = 1.0 - smoothstep(0.12, 0.45, cyc);
  }

  let n = v.normal / max(length(v.normal), 1e-6);
  let l = -normalize(frame.lightDir.xyz);
  let ndl = dot(n, l);
  let faceSoft = clamp(mat.edgeParams.z * frame.light1.w * 1.8, 0.0, 0.9);   // 顔のパーツだけ > 0
  let shadow = mix(mix(1.0, shadowFactor(v.worldPos, n), mat.edgeParams.y), 1.0, faceSoft * 0.75);
  let dims = vec2i(frame.viewport.xy);
  let ao = mix(textureLoad(aoTex, clamp(vec2i(v.clip.xy), vec2i(0), dims - vec2i(1)), 0).r, 1.0, faceSoft * 0.7);

  var tex = vec4f(1);
  if (mat.flags.x > 0.5) { tex = textureSample(baseTex, smp, v.uv); }
  let alpha = mat.diffuse.a * tex.a;
  if (alpha < 0.01) { discard; }

  // 陰影: トゥーン(v=0 が明部、v=1 が暗部。影の中は暗部側へ)と、滑らかなランバートを混ぜる
  let tv = max(clamp(0.5 - 0.5 * ndl, 0.0, 1.0), (1.0 - shadow) * 0.98);
  var toonCol = vec3f(1);
  if (mat.flags.y > 0.5) {
    toonCol = textureSample(toonTex, smp, vec2f(0.5, tv)).rgb;
  } else {
    toonCol = vec3f(mix(1.0, 0.72, smoothstep(0.45, 0.6, tv)));
  }
  let wrap = smoothstep(-0.2, 0.9, ndl);
  let smoothCol = vec3f(mix(0.5, 1.0, wrap) * mix(0.55, 1.0, shadow));
  // 顔は暗部の下限だけ持ち上げる(明部はそのまま)ので、立体感の陰影は残る
  let shadeRaw = mix(smoothCol, toonCol, frame.light1.x);
  let shadeFloor = mix(shadeRaw, max(shadeRaw, vec3f(0.78)), faceSoft);
  // 顔の影は「暗く」せず「暖かく」する: 固いトゥーンの境界をなだらかにし、影の部分を肌色寄りの暖色にする
  let faceWrap = smoothstep(-0.55, 0.95, ndl);
  let faceWarm = vec3f(1.0, 0.86, 0.84);
  let softShade = mix(faceWarm * 0.9, vec3f(1.0), faceWrap) * mix(0.93, 1.0, shadow);
  let shade = mix(shadeFloor, softShade, faceSoft * 0.85);

  var base = clamp(mat.diffuse.rgb + mat.ambient.rgb * 0.5, vec3f(0), vec3f(1)) * tex.rgb;
  if (mat.flags.w > 0.5) {
    let vn = normalize(frame.viewProj * vec4f(n, 0)).xy;
    let sUv = vec2f(vn.x * 0.5 + 0.5, 0.5 - vn.y * 0.5);
    let s = textureSample(sphereTex, smp, sUv).rgb;
    if (mat.flags.z > 1.5) { base = base + s; } else { base = base * s; }
  }

  base = base * (1.0 + microMod);
  let viewDir = normalize(frame.eye.xyz - v.worldPos);
  let nv = max(dot(n, viewDir), 0.0);
  let hemi = mix(frame.ground.rgb, frame.sky.rgb, n.y * 0.5 + 0.5) * frame.light0.x;
  var col = base * (shade * frame.light0.y + hemi) * frame.light1.z;
  col = col * mix(1.0, ao, frame.light1.y);          // 接触の暗がり(SSAO)

  // 顔のパーツは、暗いステージでも表情が読めるよう、正面からの柔らかい光で持ち上げる
  let faceLift = mat.edgeParams.z * frame.light1.w;
  col += base * faceLift * 0.14 * (0.4 + 0.6 * max(dot(n, viewDir), 0.0));
  // やわらかい発光感(ソフトフォーカス): 明るい肌に、ごく薄い暖色の光をにじませる
  col += base * vec3f(1.0, 0.9, 0.88) * faceLift * 0.08 * pow(clamp(1.0 - dot(n, viewDir), 0.0, 1.0), 2.0);

  // リムライト: 光側の輪郭を縁取る
  // 注意: nv は誤差で 1 を超えることがあり、pow(負数, 3.0) は NaN になる。必ず 0..1 に収めてから 3 乗する
  let edgeFactor = clamp(1.0 - nv, 0.0, 1.0);
  let rim = edgeFactor * edgeFactor * edgeFactor * smoothstep(-0.3, 0.6, ndl) * frame.light0.z;
  col += rim * frame.sky.rgb * (base * 0.5 + vec3f(0.35)) * mix(1.0, ao, 0.5);

  let hv = l + viewDir;
  let h = hv / max(length(hv), 1e-6);
  let spec = mat.specular.rgb * pow(max(dot(n, h), 0.0), max(mat.specular.a, 1.0)) * shadow * frame.light0.w;
  col += spec * 0.5;

  // ================= 質感(物理ベース) =================
  if (kind != 0u && pbrK > 0.001) {
    var rough = mat.pbr.x;
    var specK = mat.pbr.y;
    var sheenK = mat.pbr.z;
    var bumpK = mat.pbr.w;
    let sss = mat.pbr2.x;
    let metallic = mat.pbr2.z;
    // 布の材質のうち、脚に影響される頂点はストッキング(サテン)の質感へ寄せる
    if (kind == 2u) {
      let m = v.legMask;
      rough = mix(rough, 0.30, m); specK = mix(specK, 0.75, m); sheenK = mix(sheenK, 0.30, m); bumpK = mix(bumpK, 0.025, m);
    }
    // 微細な凹凸(高さ場の微分から法線を傾ける)
    var nn = n;
    if (bumpK > 0.0 && bumpFade > 0.0) {
      let r1 = cross(dpy, n);
      let r2 = cross(n, dpx);
      let det = dot(dpx, r1);
      if (abs(det) > 1e-9) {
        let grad = sign(det) * (dhx * r1 + dhy * r2);
        nn = normalize(abs(det) * n - bumpK * bumpFade * 0.6 * grad);
      }
    }
    let ndv2 = max(dot(nn, viewDir), 1e-3);
    let ndl2 = dot(nn, l);
    let f0s = select(0.04, 0.028, kind == 1u);          // 肌は反射率がやや低い
    let f0 = mix(vec3f(f0s), base, metallic);

    // 直接光(キーライト + ステージの色付きライト 2 灯)の GGX 鏡面。肌は 2 層(鋭い + ぼんやり)
    var specSum = ggx(nn, viewDir, l, rough, f0) * frame.light0.y * shadow * 3.0;
    specSum += ggx(nn, viewDir, frame.rimA.xyz, rough, f0) * frame.rimAc.rgb * frame.rimA.w * 2.4;
    specSum += ggx(nn, viewDir, frame.rimB.xyz, rough, f0) * frame.rimBc.rgb * frame.rimB.w * 2.4;
    if (kind == 1u) {
      let r2 = min(rough * 1.8, 1.0);
      specSum = specSum * 0.65 + (ggx(nn, viewDir, l, r2, f0) * frame.light0.y * shadow * 3.0
        + ggx(nn, viewDir, frame.rimA.xyz, r2, f0) * frame.rimAc.rgb * frame.rimA.w * 2.4
        + ggx(nn, viewDir, frame.rimB.xyz, r2, f0) * frame.rimBc.rgb * frame.rimB.w * 2.4) * 0.35;
    }
    // 環境の映り込み(ステージのライトが艶のある面に映る)
    let R = reflect(-viewDir, nn);
    let Fe = f0 + (max(vec3f(1.0 - rough), f0) - f0) * pow5(1.0 - ndv2);
    let envSpec = envLight(R, rough, l) * Fe * mix(1.0, ao, 0.7);

    // 生地のツヤ(シーン): 縁で光が柔らかく広がる。ステージの色付きライトを受ける
    let sheenEdge = pow(clamp(1.0 - ndv2, 0.0, 1.0), 3.0);
    let sheenCol = mix(vec3f(1.0), base, 0.6);
    let sheenLight = vec3f(frame.light0.y * (0.25 + 0.75 * clamp(ndl2 * 0.5 + 0.5, 0.0, 1.0)) * mix(0.5, 1.0, shadow))
      + frame.rimAc.rgb * frame.rimA.w * (0.4 + 0.6 * max(dot(nn, frame.rimA.xyz), 0.0))
      + frame.rimBc.rgb * frame.rimB.w * (0.4 + 0.6 * max(dot(nn, frame.rimB.xyz), 0.0));
    let sheen = sheenK * sheenEdge * sheenCol * sheenLight * (1.0 + microMod * 4.0);

    // 肌の皮下散乱: 明暗の境目が赤く透け、逆光で縁が透ける
    var sssTerm = vec3f(0.0);
    if (sss > 0.0) {
      let band = smoothstep(-0.25, 0.3, ndl2) * (1.0 - smoothstep(0.3, 0.85, ndl2));
      sssTerm += base * vec3f(1.0, 0.36, 0.24) * band * sss * frame.light0.y * 0.5 * mix(0.6, 1.0, shadow);
      let back = pow(clamp(dot(viewDir, -l), 0.0, 1.0), 3.0) * edgeFactor;
      sssTerm += base * vec3f(1.0, 0.45, 0.3) * back * sss * 0.5;
      sssTerm += base * frame.rimAc.rgb * frame.rimA.w * pow(clamp(dot(viewDir, -frame.rimA.xyz), 0.0, 1.0), 3.0) * edgeFactor * sss * 0.35;
      sssTerm += base * frame.rimBc.rgb * frame.rimB.w * pow(clamp(dot(viewDir, -frame.rimB.xyz), 0.0, 1.0), 3.0) * edgeFactor * sss * 0.35;
    }

    // MMD 由来の簡易スペキュラを弱め、質感で置き換える。金属は拡散を弱める
    col -= spec * 0.5 * pbrK * 0.8;
    col *= 1.0 - metallic * 0.85 * pbrK;
    col += pbrK * ((specSum + envSpec) * specK * mix(1.0, ao, 0.6) + sheen + sssTerm);
  }

  // ステージの色付きライト(左右の逆光): 面の向きと輪郭で受ける
  let la = max(dot(n, frame.rimA.xyz), 0.0);
  let lb = max(dot(n, frame.rimB.xyz), 0.0);
  col += base * frame.rimAc.rgb * frame.rimA.w * (la * la * 0.9 + edgeFactor * edgeFactor * la * 1.4);
  col += base * frame.rimBc.rgb * frame.rimB.w * (lb * lb * 0.9 + edgeFactor * edgeFactor * lb * 1.4);

  // 万一 NaN/Inf が出てもブルームで画面に広がらないよう、有限の範囲に収める
  col = clamp(clean3(col), vec3f(0.0), vec3f(32.0));
  return vec4f(col, alpha);
}

// ---- 輪郭線(反転ハル): 法線方向に画面上で一定の太さだけ押し出す ----
@vertex fn vs_edge(i: VsIn, @builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
  let s = skinVertex(i, vid);
  var clip = frame.viewProj * vec4f(s.pos, 1.0);
  let nc = (frame.viewProj * vec4f(s.normal, 0.0)).xy;
  let len = length(nc);
  if (len > 1e-5) {
    let thickness = mat.edgeParams.x * i.edgeScale * frame.viewport.z;
    let off = (nc / len) * thickness * 2.0 / frame.viewport.xy;
    clip = vec4f(clip.xy + off * clip.w, clip.zw);
  }
  return clip;
}
@fragment fn fs_edge() -> @location(0) vec4f { return mat.edgeColor; }

// ---- シャドウマップ(深度のみ。アルファテストあり) ----
struct ShadowOut { @builtin(position) clip: vec4f, @location(0) uv: vec2f };
@vertex fn vs_shadow(i: VsIn, @builtin(vertex_index) vid: u32) -> ShadowOut {
  let s = skinVertex(i, vid);
  var o: ShadowOut;
  o.clip = frame.lightViewProj * vec4f(s.pos, 1.0);
  o.uv = i.uv;
  return o;
}
@fragment fn fs_shadow(v: ShadowOut) {
  var a = mat.diffuse.a;
  if (mat.flags.x > 0.5) { a = a * textureSample(baseTex, smp, v.uv).a; }
  if (a < 0.5) { discard; }
}

// ---- 深度プリパス(SSAO 用。アルファテストあり) ----
@vertex fn vs_depth(i: VsIn, @builtin(vertex_index) vid: u32) -> ShadowOut {
  let s = skinVertex(i, vid);
  var o: ShadowOut;
  o.clip = frame.viewProj * vec4f(s.pos, 1.0);
  o.uv = i.uv;
  return o;
}

// ---- 地面(影だけを受ける) ----
struct GroundOut { @builtin(position) clip: vec4f, @location(0) wp: vec3f };
@vertex fn vs_ground(@builtin(vertex_index) vid: u32) -> GroundOut {
  var q = array<vec2f, 6>(vec2f(-1, -1), vec2f(1, -1), vec2f(1, 1), vec2f(-1, -1), vec2f(1, 1), vec2f(-1, 1));
  let p = vec3f(q[vid].x * 80.0, 0.0, q[vid].y * 80.0);
  var o: GroundOut;
  o.clip = frame.viewProj * vec4f(p, 1.0);
  o.wp = p;
  return o;
}
@fragment fn fs_ground(v: GroundOut) -> @location(0) vec4f {
  let s = shadowFactor(v.wp, vec3f(0, 1, 0));
  return vec4f(0.05, 0.06, 0.12, (1.0 - s) * 0.38);
}
`;
