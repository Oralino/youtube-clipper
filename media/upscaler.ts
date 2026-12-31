import { createYuvReader } from "./trueColours.ts";
import { createProgram, createTarget, createTexture } from "./webgl.ts";

// Catmull-Rom: a smooth enlargement that keeps edges firmer than the browser's own scaling.
const ENLARGE = `#version 300 es
precision highp float;
uniform sampler2D source;
uniform vec2 target;
out vec4 color;
vec4 weights(float t) {
  return 0.5 * vec4(
    -t + 2.0 * t * t - t * t * t,
    2.0 - 5.0 * t * t + 3.0 * t * t * t,
    t + 4.0 * t * t - 3.0 * t * t * t,
    -t * t + t * t * t);
}
void main() {
  ivec2 size = textureSize(source, 0);
  vec2 at = gl_FragCoord.xy / target * vec2(size) - 0.5;
  ivec2 base = ivec2(floor(at));
  vec4 wx = weights(fract(at.x)), wy = weights(fract(at.y));
  vec3 sum = vec3(0.0);
  for (int y = 0; y < 4; y++)
    for (int x = 0; x < 4; x++)
      sum += texelFetch(source, clamp(base + ivec2(x - 1, y - 1), ivec2(0), size - 1), 0).rgb * wx[x] * wy[y];
  color = vec4(clamp(sum, 0.0, 1.0), 1.0);
}`;

// Contrast-adaptive sharpening: strong on soft edges, gentle where there's already contrast, so it
// doesn't draw halos.
const SHARPEN = `#version 300 es
precision highp float;
uniform sampler2D source;
out vec4 color;
vec3 at(ivec2 p) {
  return texelFetch(source, clamp(p, ivec2(0), textureSize(source, 0) - 1), 0).rgb;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = at(p), n = at(p + ivec2(0, -1)), s = at(p + ivec2(0, 1)), w = at(p + ivec2(-1, 0)), e = at(p + ivec2(1, 0));
  vec3 low = min(c, min(min(n, s), min(w, e))), high = max(c, max(max(n, s), max(w, e)));
  vec3 amount = sqrt(clamp(min(low, 1.0 - high) / max(high, 1e-4), 0.0, 1.0)) * -0.16;
  color = vec4(clamp(((n + s + w + e) * amount + c) / (1.0 + 4.0 * amount), 0.0, 1.0), 1.0);
}`;

/**
 * Enlarges and sharpens video frames on the graphics card, for "Upscale" in upscaleClip and convertToMp4. It
 * makes edges crisper but can't add detail that isn't in the video. Returns null without WebGL 2.
 */
export function createUpscaler(width: number, height: number) {
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
  if (!gl || gl.getParameter(gl.MAX_TEXTURE_SIZE) < Math.max(width, height * 1.5)) return null;

  const enlarge = createProgram(gl, ENLARGE);
  const sharpen = createProgram(gl, SHARPEN);
  const frameTexture = createTexture(gl);
  const large = createTarget(gl, width, height);
  const sharp = createTarget(gl, width, height);
  const read = createYuvReader(gl, width, height);
  gl.useProgram(enlarge);
  gl.uniform2f(gl.getUniformLocation(enlarge, "target"), width, height);
  const draw = (program: WebGLProgram, from: WebGLTexture, to: WebGLFramebuffer) => {
    gl.useProgram(program);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  return {
    /** A new, upscaled frame with the same time. */
    draw(frame: VideoFrame): VideoFrame {
      if (gl.isContextLost()) throw new Error("the graphics card stopped responding");
      gl.bindTexture(gl.TEXTURE_2D, frameTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.viewport(0, 0, width, height);
      draw(enlarge, frameTexture, large.buffer);
      draw(sharpen, large.texture, sharp.buffer);
      return read(sharp.texture, frame.timestamp);
    },
    /** Frees the graphics memory now; browsers only allow a few of these at a time. */
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
