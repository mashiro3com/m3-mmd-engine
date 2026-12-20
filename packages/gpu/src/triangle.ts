import type { GpuContext } from "./device";

const WGSL = /* wgsl */ `
struct VsOut { @builtin(position) pos: vec4f, @location(0) color: vec3f };

@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var p = array<vec2f, 3>(vec2f(0.0, 0.6), vec2f(-0.6, -0.5), vec2f(0.6, -0.5));
  var c = array<vec3f, 3>(vec3f(1, 0.4, 0.6), vec3f(0.4, 0.8, 1), vec3f(1, 0.9, 0.4));
  var o: VsOut;
  o.pos = vec4f(p[i], 0, 1);
  o.color = c[i];
  return o;
}

@fragment fn fs(in: VsOut) -> @location(0) vec4f { return vec4f(in.color, 1); }
`;

/** M0 動作確認用。戻り値の stop() で描画ループ停止。 */
export function createTriangleRenderer(gpu: GpuContext): { stop(): void } {
  const { device, context, format } = gpu;
  const module = device.createShaderModule({ code: WGSL });
  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [{ format }] },
    primitive: { topology: "triangle-list" },
  });

  let raf = 0;
  const frame = () => {
    gpu.resize();
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({
      colorAttachments: [
        {
          view: context.getCurrentTexture().createView(),
          clearValue: { r: 0.06, g: 0.07, b: 0.1, a: 1 },
          loadOp: "clear",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(pipeline);
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);
  return { stop: () => cancelAnimationFrame(raf) };
}
