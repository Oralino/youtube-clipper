import { createProgram, createTarget, createTexture } from "./webgl.ts";

// Writes the YUV planes one after the other, four bytes to a pixel. A line holds one line of brightness, or
// two half-width lines of a colour.
const TO_YUV = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D source;
uniform ivec2 size;
uniform int stride;
out vec4 bytes;
const float KR = 0.2126, KB = 0.0722;
vec3 at(int x, int y) {
  return texelFetch(source, clamp(ivec2(x, y), ivec2(0), size - 1), 0).rgb;
}
float luma(vec3 c) {
  return dot(c, vec3(KR, 1.0 - KR - KB, KB));
}
float value(int index) {
  int brightness = stride * size.y, colour = brightness / 4;
  if (index < brightness) return (16.0 + 219.0 * luma(at(index % stride, index / stride))) / 255.0;
  index -= brightness;
  bool isV = index >= colour;
  if (isV) index -= colour;
  int x = index % (stride / 2) * 2, y = index / (stride / 2) * 2;
  // One colour for every 2x2 pixels.
  vec3 c = (at(x, y) + at(x + 1, y) + at(x, y + 1) + at(x + 1, y + 1)) / 4.0;
  float difference = isV ? (c.r - luma(c)) / (2.0 * (1.0 - KR)) : (c.b - luma(c)) / (2.0 * (1.0 - KB));
  return (128.0 + 224.0 * difference) / 255.0;
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  int first = p.y * stride + p.x * 4;
  bytes = vec4(value(first), value(first + 1), value(first + 2), value(first + 3));
}`;

/**
 * Turns an RGB picture in a texture (first line on top) into a YUV frame, on the graphics card, with the HD
 * formula (BT.709). Encoders do that themselves too, but not reliably (2026-12-31): Firefox's uses another
 * formula than its decoder, which gives the picture a tint, and Chrome's hardware one makes dark parts darker
 * and light ones lighter. Firefox's decoder uses the HD formula whatever the video says, so this reverses
 * exactly that. Used by createColourFixer here and by upscaler.ts. `width` and `height` are even.
 */
export function createYuvReader(gl: WebGL2RenderingContext, width: number, height: number) {
  const stride = Math.ceil(width / 4) * 4;
  const lines = height * 1.5;
  const program = createProgram(gl, TO_YUV);
  const { buffer } = createTarget(gl, stride / 4, lines);
  gl.useProgram(program);
  gl.uniform2i(gl.getUniformLocation(program, "size"), width, height);
  gl.uniform1i(gl.getUniformLocation(program, "stride"), stride);
  const padded = new Uint8Array(stride * lines);
  const yuv = stride === width ? padded : new Uint8Array(width * lines);

  return (source: WebGLTexture, timestamp: number): VideoFrame => {
    gl.bindTexture(gl.TEXTURE_2D, source);
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.viewport(0, 0, stride / 4, lines);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.readPixels(0, 0, stride / 4, lines, gl.RGBA, gl.UNSIGNED_BYTE, padded);
    if (gl.isContextLost()) throw new Error("the graphics card stopped responding");
    if (yuv !== padded) removePadding(padded, yuv, stride, width, height);
    return new VideoFrame(yuv, {
      format: "I420",
      codedWidth: width,
      codedHeight: height,
      timestamp,
      colorSpace: { matrix: "bt709", primaries: "bt709", transfer: "bt709", fullRange: false },
    });
  };
}

/** Makes the lines `width` long. A VideoFrame can be given longer ones, but Firefox then mixes them up. */
function removePadding(
  from: Uint8Array,
  to: Uint8Array,
  stride: number,
  width: number,
  height: number,
) {
  let read = 0;
  let written = 0;
  const copyLines = (count: number, long: number, short: number) => {
    for (let line = 0; line < count; line++, read += long, written += short) {
      to.set(from.subarray(read, read + short), written);
    }
  };
  copyLines(height, stride, width);
  copyLines(height, stride / 2, width / 2);
}

/**
 * Gives cleanStart frames its encoder keeps the colours of (see `createYuvReader`). Firefox decodes to RGB;
 * other frames are used as they are.
 */
export function createColourFixer(width: number, height: number) {
  let gl: WebGL2RenderingContext | null | undefined;
  let texture: WebGLTexture;
  let read: ReturnType<typeof createYuvReader>;
  return {
    async fix(frame: VideoFrame): Promise<VideoFrame> {
      if (!/^(RGB|BGR)/.test(frame.format ?? "")) return frame.clone();
      if (gl === undefined) {
        gl = new OffscreenCanvas(1, 1).getContext("webgl2");
        if (gl && gl.getParameter(gl.MAX_TEXTURE_SIZE) < Math.max(width, height * 1.5)) gl = null;
        if (gl) {
          read = createYuvReader(gl, width, height);
          texture = createTexture(gl);
        }
      }
      if (!gl) return withoutWebGl(frame);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame);
      return read(texture, frame.timestamp);
    },
    dispose() {
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}

/** The same without a graphics card, many times slower. */
async function withoutWebGl(frame: VideoFrame): Promise<VideoFrame> {
  const { format, displayWidth: width, displayHeight: height } = frame;
  const rgb = new Uint8Array(frame.allocationSize());
  const [{ offset, stride }] = (await frame.copyTo(rgb)) as [PlaneLayout];
  const [red, blue] = format!.startsWith("BGR") ? [2, 0] : [0, 2];
  const [kr, kb] = [0.2126, 0.0722];
  const kg = 1 - kr - kb;
  const toLuma = 219 / 255;
  const toU = 224 / 255 / (2 * (1 - kb));
  const toV = 224 / 255 / (2 * (1 - kr));
  const yuv = new Uint8Array((width * height * 3) / 2);
  const uAt = width * height;
  const vAt = uAt + uAt / 4;
  for (let y = 0, out = 0; y < height; y++) {
    for (let x = 0, at = offset + y * stride; x < width; x++, at += 4) {
      const luma = kr * rgb[at + red]! + kg * rgb[at + 1]! + kb * rgb[at + blue]!;
      yuv[out++] = 16.5 + toLuma * luma;
    }
  }
  // One colour for every 2x2 pixels.
  for (let y = 0, out = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2, out++) {
      const at = offset + y * stride + x * 4;
      const mean = (channel: number) =>
        (rgb[at + channel]! +
          rgb[at + 4 + channel]! +
          rgb[at + stride + channel]! +
          rgb[at + stride + 4 + channel]!) /
        4;
      const [r, g, b] = [mean(red), mean(1), mean(blue)];
      const luma = kr * r + kg * g + kb * b;
      yuv[uAt + out] = 128.5 + toU * (b - luma);
      yuv[vAt + out] = 128.5 + toV * (r - luma);
    }
  }
  return new VideoFrame(yuv, {
    format: "I420",
    codedWidth: width,
    codedHeight: height,
    timestamp: frame.timestamp,
    colorSpace: frame.colorSpace,
  });
}
