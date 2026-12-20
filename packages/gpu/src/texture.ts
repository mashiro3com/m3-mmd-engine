const MIP_WGSL = /* wgsl */ `
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var smp: sampler;
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
  var q = array<vec2f, 3>(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  var o: V;
  o.p = vec4f(q[i], 0, 1);
  o.uv = vec2f((q[i].x + 1) * 0.5, 1 - (q[i].y + 1) * 0.5);
  return o;
}
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(src, smp, v.uv); }
`;

const mipCache = new WeakMap<GPUDevice, Map<GPUTextureFormat, { pipeline: GPURenderPipeline; sampler: GPUSampler }>>();

function mipPipeline(device: GPUDevice, format: GPUTextureFormat) {
  let byFormat = mipCache.get(device);
  if (!byFormat) mipCache.set(device, (byFormat = new Map()));
  let e = byFormat.get(format);
  if (!e) {
    const module = device.createShaderModule({ code: MIP_WGSL });
    e = {
      pipeline: device.createRenderPipeline({
        layout: "auto",
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: "fs", targets: [{ format }] },
      }),
      sampler: device.createSampler({ minFilter: "linear", magFilter: "linear" }),
    };
    byFormat.set(format, e);
  }
  return e;
}

/** 2D テクスチャのミップチェーンを GPU で生成する(box/linear ダウンサンプル)。 */
export function generateMipmaps(device: GPUDevice, texture: GPUTexture): void {
  const { pipeline, sampler } = mipPipeline(device, texture.format);
  const enc = device.createCommandEncoder();
  for (let level = 1; level < texture.mipLevelCount; level++) {
    const bg = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 }) },
        { binding: 1, resource: sampler },
      ],
    });
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bg);
    pass.draw(3);
    pass.end();
  }
  device.queue.submit([enc.finish()]);
}

export function createSolidTexture(device: GPUDevice, rgba: [number, number, number, number]): GPUTexture {
  const t = device.createTexture({
    size: [1, 1],
    format: "rgba8unorm",
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
  });
  device.queue.writeTexture({ texture: t }, new Uint8Array(rgba), { bytesPerRow: 4 }, [1, 1]);
  return t;
}

/** 画像 URL からミップ付きテクスチャを作る。MMD 互換のため sRGB 変換は行わない(rgba8unorm)。 */
export async function loadImageTexture(device: GPUDevice, url: string): Promise<GPUTexture> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: ${res.status}`);
  const bitmap = await createImageBitmap(await res.blob(), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  const mips = Math.floor(Math.log2(Math.max(bitmap.width, bitmap.height))) + 1;
  const texture = device.createTexture({
    size: [bitmap.width, bitmap.height],
    format: "rgba8unorm",
    mipLevelCount: mips,
    usage:
      GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture({ source: bitmap }, { texture }, [bitmap.width, bitmap.height]);
  bitmap.close();
  generateMipmaps(device, texture);
  return texture;
}
