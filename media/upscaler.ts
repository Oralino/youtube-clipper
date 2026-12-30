const VERTEX = `#version 300 es
void main() {
  vec2 corner = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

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
// doesn't draw halos. Also turns the picture upright, since WebGL's rows start at the bottom.
const SHARPEN = `#version 300 es
precision highp float;
uniform sampler2D source;
out vec4 color;
vec3 at(ivec2 p) {
  return texelFetch(source, clamp(p, ivec2(0), textureSize(source, 0) - 1), 0).rgb;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  p.y = textureSize(source, 0).y - 1 - p.y;
  vec3 c = at(p), n = at(p + ivec2(0, -1)), s = at(p + ivec2(0, 1)), w = at(p + ivec2(-1, 0)), e = at(p + ivec2(1, 0));
  vec3 low = min(c, min(min(n, s), min(w, e))), high = max(c, max(max(n, s), max(w, e)));
  vec3 amount = sqrt(clamp(min(low, 1.0 - high) / max(high, 1e-4), 0.0, 1.0)) * -0.16;
  color = vec4(clamp(((n + s + w + e) * amount + c) / (1.0 + 4.0 * amount), 0.0, 1.0), 1.0);
}`;

/**
 * Enlarges and sharpens video frames on the graphics card, for convertToMp4's "Upscale". It makes edges
 * crisper but can't add detail that isn't in the recording. Returns null without WebGL 2.
 */
export function createUpscaler(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  // The encoder reads the canvas after `draw` returns, so its contents have to stay.
  const gl = canvas.getContext("webgl2", { alpha: false, preserveDrawingBuffer: true });
  if (!gl || gl.getParameter(gl.MAX_TEXTURE_SIZE) < Math.max(width, height)) return null;

  const enlarge = createProgram(gl, ENLARGE);
  const sharpen = createProgram(gl, SHARPEN);
  const frameTexture = createTexture(gl);
  const largeTexture = createTexture(gl);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const largeBuffer = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, largeBuffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, largeTexture, 0);
  gl.viewport(0, 0, width, height);

  return {
    draw(frame: VideoFrame): OffscreenCanvas {
      if (gl.isContextLost()) throw new Error("the graphics card stopped responding");
      gl.bindTexture(gl.TEXTURE_2D, frameTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      gl.useProgram(enlarge);
      gl.uniform2f(gl.getUniformLocation(enlarge, "target"), width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, largeBuffer);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      gl.bindTexture(gl.TEXTURE_2D, largeTexture);
      gl.useProgram(sharpen);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return canvas;
    },
    /** Frees the graphics memory now; browsers only allow a few of these at a time. */
    dispose() {
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

function createProgram(gl: WebGL2RenderingContext, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(`the upscaler didn't compile: ${gl.getProgramInfoLog(program)}`);
  }
  return program;
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const [name, value] of [
    [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
    [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
  ] as const) {
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  }
  return texture;
}
