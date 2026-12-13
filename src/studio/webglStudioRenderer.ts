/**
 * Clean-room standalone WebGL2 renderer for StudioRigManifest (47-part pipeline)
 * featuring hardware Stencil Buffer clipping, dynamic bangs shadow projection,
 * bangs-through brows/upper lashes, and wireframe mesh overlay.
 */
import type { GridMesh } from "./bezierWarp";
import { deformStudioPartMesh } from "./deformer";
import {
  DEFAULT_STUDIO_RENDER_EFFECTS,
  type StudioParameters,
  type StudioPartSpec,
  type StudioPhysicsOutputs,
  type StudioRenderEffects,
  type StudioRigManifest,
} from "./types";

const STUDIO_VERT_SRC = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
uniform vec2 u_canvasSize;
uniform vec2 u_offsetPx;
out vec2 v_uv;
void main() {
  vec2 p = a_pos + u_offsetPx;
  vec2 clip = vec2(
    (p.x / u_canvasSize.x) * 2.0 - 1.0,
    1.0 - (p.y / u_canvasSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = a_uv;
}
`;

const STUDIO_FRAG_SRC = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_alpha;
uniform float u_alphaCutoff;
uniform float u_shadowMode;
uniform vec3 u_shadowTint;
out vec4 fragColor;
void main() {
  vec4 texel = texture(u_tex, v_uv);
  if (u_alphaCutoff > 0.0 && texel.a <= u_alphaCutoff) {
    discard;
  }
  if (u_shadowMode > 0.5) {
    float sa = texel.a * u_alpha;
    fragColor = vec4(u_shadowTint * sa, sa);
    return;
  }
  fragColor = texel * u_alpha;
}
`;

const WIRE_VERT_SRC = `#version 300 es
in vec2 a_pos;
uniform vec2 u_canvasSize;
void main() {
  vec2 clip = vec2(
    (a_pos.x / u_canvasSize.x) * 2.0 - 1.0,
    1.0 - (a_pos.y / u_canvasSize.y) * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
}
`;

const WIRE_FRAG_SRC = `#version 300 es
precision highp float;
uniform vec4 u_wireColor;
out vec4 fragColor;
void main() {
  fragColor = u_wireColor;
}
`;

function compileGlsl(
  gl: WebGL2RenderingContext,
  type: number,
  src: string,
): WebGLShader | null {
  const s = gl.createShader(type);
  if (!s) return null;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    gl.deleteShader(s);
    return null;
  }
  return s;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string,
): WebGLProgram | null {
  const vs = compileGlsl(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileGlsl(gl, gl.FRAGMENT_SHADER, fragSrc);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const prog = gl.createProgram();
  if (!prog) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog);
    return null;
  }
  return prog;
}

export interface StudioPartDrawEntry {
  part: StudioPartSpec;
  grid: GridMesh;
  texture: TexImageSource;
}

interface PartGlCache {
  tex: WebGLTexture;
  source: TexImageSource;
  posVbo: WebGLBuffer;
  uvVbo: WebGLBuffer;
  ibo: WebGLBuffer;
  wireIbo: WebGLBuffer;
  wireCount: number;
  deformedXY: Float32Array;
}

function buildWireframeIndices(triIndices: Uint16Array): Uint16Array {
  const lineCount = triIndices.length * 2;
  const lines = new Uint16Array(lineCount);
  let k = 0;
  for (let i = 0; i < triIndices.length; i += 3) {
    const a = triIndices[i];
    const b = triIndices[i + 1];
    const c = triIndices[i + 2];
    lines[k++] = a;
    lines[k++] = b;
    lines[k++] = b;
    lines[k++] = c;
    lines[k++] = c;
    lines[k++] = a;
  }
  return lines;
}

export class StudioWebGL2Renderer {
  readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly mainProg: WebGLProgram;
  private readonly wireProg: WebGLProgram;
  private readonly caches = new Map<string, PartGlCache>();
  private disposed = false;

  private readonly locMainPos: number;
  private readonly locMainUv: number;
  private readonly locCanvasSize: WebGLUniformLocation | null;
  private readonly locOffsetPx: WebGLUniformLocation | null;
  private readonly locTex: WebGLUniformLocation | null;
  private readonly locAlpha: WebGLUniformLocation | null;
  private readonly locAlphaCutoff: WebGLUniformLocation | null;
  private readonly locShadowMode: WebGLUniformLocation | null;
  private readonly locShadowTint: WebGLUniformLocation | null;

  private readonly locWirePos: number;
  private readonly locWireCanvas: WebGLUniformLocation | null;
  private readonly locWireColor: WebGLUniformLocation | null;

  private constructor(
    canvas: HTMLCanvasElement,
    gl: WebGL2RenderingContext,
    mainProg: WebGLProgram,
    wireProg: WebGLProgram,
  ) {
    this.canvas = canvas;
    this.gl = gl;
    this.mainProg = mainProg;
    this.wireProg = wireProg;

    this.locMainPos = gl.getAttribLocation(mainProg, "a_pos");
    this.locMainUv = gl.getAttribLocation(mainProg, "a_uv");
    this.locCanvasSize = gl.getUniformLocation(mainProg, "u_canvasSize");
    this.locOffsetPx = gl.getUniformLocation(mainProg, "u_offsetPx");
    this.locTex = gl.getUniformLocation(mainProg, "u_tex");
    this.locAlpha = gl.getUniformLocation(mainProg, "u_alpha");
    this.locAlphaCutoff = gl.getUniformLocation(mainProg, "u_alphaCutoff");
    this.locShadowMode = gl.getUniformLocation(mainProg, "u_shadowMode");
    this.locShadowTint = gl.getUniformLocation(mainProg, "u_shadowTint");

    this.locWirePos = gl.getAttribLocation(wireProg, "a_pos");
    this.locWireCanvas = gl.getUniformLocation(wireProg, "u_canvasSize");
    this.locWireColor = gl.getUniformLocation(wireProg, "u_wireColor");
  }

  static create(width: number, height: number): StudioWebGL2Renderer | null {
    if (typeof document === "undefined") return null;
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      stencil: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
    });
    if (!gl) return null;

    const mainProg = linkProgram(gl, STUDIO_VERT_SRC, STUDIO_FRAG_SRC);
    const wireProg = linkProgram(gl, WIRE_VERT_SRC, WIRE_FRAG_SRC);
    if (!mainProg || !wireProg) {
      if (mainProg) gl.deleteProgram(mainProg);
      if (wireProg) gl.deleteProgram(wireProg);
      return null;
    }

    return new StudioWebGL2Renderer(canvas, gl, mainProg, wireProg);
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private ensureCache(entry: StudioPartDrawEntry): PartGlCache | null {
    const gl = this.gl;
    let cache = this.caches.get(entry.part.id);
    if (!cache) {
      const tex = gl.createTexture();
      const posVbo = gl.createBuffer();
      const uvVbo = gl.createBuffer();
      const ibo = gl.createBuffer();
      const wireIbo = gl.createBuffer();
      if (!tex || !posVbo || !uvVbo || !ibo || !wireIbo) {
        if (tex) gl.deleteTexture(tex);
        if (posVbo) gl.deleteBuffer(posVbo);
        if (uvVbo) gl.deleteBuffer(uvVbo);
        if (ibo) gl.deleteBuffer(ibo);
        if (wireIbo) gl.deleteBuffer(wireIbo);
        return null;
      }

      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, entry.texture);

      gl.bindBuffer(gl.ARRAY_BUFFER, uvVbo);
      gl.bufferData(gl.ARRAY_BUFFER, entry.grid.uv, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, entry.grid.indices, gl.STATIC_DRAW);

      const wireIdx = buildWireframeIndices(entry.grid.indices);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, wireIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIdx, gl.STATIC_DRAW);

      cache = {
        tex,
        source: entry.texture,
        posVbo,
        uvVbo,
        ibo,
        wireIbo,
        wireCount: wireIdx.length,
        deformedXY: new Float32Array(entry.grid.vertexCount * 2),
      };
      this.caches.set(entry.part.id, cache);
    } else {
      if (cache.source !== entry.texture) {
        gl.bindTexture(gl.TEXTURE_2D, cache.tex);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, entry.texture);
        cache.source = entry.texture;
      }
      if (cache.deformedXY.length !== entry.grid.vertexCount * 2) {
        cache.deformedXY = new Float32Array(entry.grid.vertexCount * 2);
        gl.bindBuffer(gl.ARRAY_BUFFER, cache.uvVbo);
        gl.bufferData(gl.ARRAY_BUFFER, entry.grid.uv, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cache.ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, entry.grid.indices, gl.STATIC_DRAW);
        const wireIdx = buildWireframeIndices(entry.grid.indices);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cache.wireIbo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, wireIdx, gl.STATIC_DRAW);
        cache.wireCount = wireIdx.length;
      }
    }
    return cache;
  }

  private drawMesh(
    cache: PartGlCache,
    indexCount: number,
    alpha: number,
    blendMode: StudioPartSpec["blendMode"],
    offsetX: number,
    offsetY: number,
    alphaCutoff: number,
    shadowMode: boolean,
  ): void {
    const gl = this.gl;
    gl.useProgram(this.mainProg);
    gl.uniform2f(this.locCanvasSize, this.canvas.width, this.canvas.height);
    gl.uniform2f(this.locOffsetPx, offsetX, offsetY);
    gl.uniform1f(this.locAlpha, alpha);
    gl.uniform1f(this.locAlphaCutoff, alphaCutoff);
    gl.uniform1f(this.locShadowMode, shadowMode ? 1 : 0);
    gl.uniform3f(this.locShadowTint, 0.48, 0.42, 0.58);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, cache.tex);
    gl.uniform1i(this.locTex, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, cache.posVbo);
    gl.vertexAttribPointer(this.locMainPos, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(this.locMainPos);

    gl.bindBuffer(gl.ARRAY_BUFFER, cache.uvVbo);
    gl.vertexAttribPointer(this.locMainUv, 2, gl.FLOAT, false, 0, 0);
    gl.enableVertexAttribArray(this.locMainUv);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cache.ibo);

    if (shadowMode) {
      gl.colorMask(true, true, true, true);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
      return;
    }

    if (blendMode === "multiply") {
      gl.colorMask(true, true, true, false);
      gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);

      gl.colorMask(true, true, true, true);
      gl.blendFuncSeparate(
        gl.ONE_MINUS_DST_ALPHA,
        gl.ONE,
        gl.ONE,
        gl.ONE_MINUS_SRC_ALPHA,
      );
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
    } else if (blendMode === "additive") {
      gl.colorMask(true, true, true, true);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
    } else {
      gl.colorMask(true, true, true, true);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_SHORT, 0);
    }
  }

  render(
    manifest: StudioRigManifest,
    entries: readonly StudioPartDrawEntry[],
    params: StudioParameters,
    physics: StudioPhysicsOutputs,
    effectsPatch?: Partial<StudioRenderEffects>,
  ): boolean {
    if (this.disposed) return false;
    const gl = this.gl;
    if (gl.isContextLost()) return false;

    const effects: StudioRenderEffects = {
      ...DEFAULT_STUDIO_RENDER_EFFECTS,
      ...effectsPatch,
    };

    this.resize(manifest.canvasWidth, manifest.canvasHeight);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.colorMask(true, true, true, true);
    gl.stencilMask(0xff);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.STENCIL_TEST);

    const ordered = [...entries]
      .filter((e) => e.part.visible !== false)
      .sort((a, b) => a.part.zIndex - b.part.zIndex);

    // Assign stencil reference numbers (1..254) to every clipping target & face_base (for bangs shadow)
    const stencilRefByPart = new Map<string, number>();
    let nextRef = 1;
    for (const e of ordered) {
      if (e.part.clipBy && !stencilRefByPart.has(e.part.clipBy) && nextRef < 254) {
        stencilRefByPart.set(e.part.clipBy, nextRef++);
      }
      if (effects.bangsShadow && e.part.role === "face_base" && !stencilRefByPart.has(e.part.id) && nextRef < 254) {
        stencilRefByPart.set(e.part.id, nextRef++);
      }
    }

    const prepared = new Map<string, { entry: StudioPartDrawEntry; cache: PartGlCache }>();
    for (const e of ordered) {
      const cache = this.ensureCache(e);
      if (!cache) return false;
      deformStudioPartMesh(
        e.part,
        e.grid,
        manifest.pivots,
        params,
        physics,
        manifest.canvasWidth,
        manifest.canvasHeight,
        cache.deformedXY,
      );
      gl.bindBuffer(gl.ARRAY_BUFFER, cache.posVbo);
      gl.bufferData(gl.ARRAY_BUFFER, cache.deformedXY, gl.DYNAMIC_DRAW);
      prepared.set(e.part.id, { entry: e, cache });
    }

    const activeStencils = new Set<string>();
    const throughEntries: Array<{ entry: StudioPartDrawEntry; cache: PartGlCache }> = [];
    let bangsDrawn = false;
    let faceId: string | null = null;

    for (const e of ordered) {
      const item = prepared.get(e.part.id);
      if (!item) continue;
      const alpha = e.part.opacity ?? 1;
      if (alpha <= 0.01) continue;

      if (e.part.role === "face_base") {
        faceId = e.part.id;
      }
      if (e.part.role === "bangs") {
        if (effects.bangsShadow && faceId && activeStencils.has(faceId)) {
          const faceRef = stencilRefByPart.get(faceId);
          if (faceRef !== undefined) {
            gl.enable(gl.STENCIL_TEST);
            gl.stencilMask(0x00);
            gl.stencilFunc(gl.EQUAL, faceRef, 0xff);
            gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
            this.drawMesh(
              item.cache,
              e.grid.indices.length,
              effects.bangsShadowAlpha,
              "normal",
              0,
              effects.bangsShadowOffsetY * manifest.canvasHeight,
              0,
              true,
            );
            gl.disable(gl.STENCIL_TEST);
          }
        }
        bangsDrawn = true;
      } else if (
        e.part.role === "brow_L" ||
        e.part.role === "brow_R" ||
        e.part.role === "eye_lashes_upper_L" ||
        e.part.role === "eye_lashes_upper_R"
      ) {
        throughEntries.push(item);
      }

      const clipRef =
        e.part.clipBy && activeStencils.has(e.part.clipBy)
          ? stencilRefByPart.get(e.part.clipBy)
          : undefined;

      if (clipRef !== undefined) {
        gl.enable(gl.STENCIL_TEST);
        gl.stencilMask(0x00);
        gl.stencilFunc(gl.EQUAL, clipRef, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
      } else {
        gl.disable(gl.STENCIL_TEST);
      }

      this.drawMesh(
        item.cache,
        e.grid.indices.length,
        alpha,
        e.part.blendMode,
        0,
        0,
        0,
        false,
      );

      const myRef = stencilRefByPart.get(e.part.id);
      if (myRef !== undefined) {
        gl.enable(gl.STENCIL_TEST);
        gl.colorMask(false, false, false, false);
        gl.stencilMask(0xff);
        gl.stencilFunc(gl.ALWAYS, myRef, 0xff);
        gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
        this.drawMesh(
          item.cache,
          e.grid.indices.length,
          1,
          "normal",
          0,
          0,
          0.05,
          false,
        );
        gl.colorMask(true, true, true, true);
        gl.stencilMask(0x00);
        gl.disable(gl.STENCIL_TEST);
        activeStencils.add(e.part.id);
      }
    }

    if (effects.bangsThrough && bangsDrawn && throughEntries.length > 0) {
      gl.disable(gl.STENCIL_TEST);
      for (const item of throughEntries) {
        const baseAlpha = item.entry.part.opacity ?? 1;
        this.drawMesh(
          item.cache,
          item.entry.grid.indices.length,
          baseAlpha * effects.bangsThroughAlpha,
          item.entry.part.blendMode,
          0,
          0,
          0,
          false,
        );
      }
    }

    if (effects.wireframe) {
      gl.disable(gl.STENCIL_TEST);
      gl.useProgram(this.wireProg);
      gl.uniform2f(this.locWireCanvas, this.canvas.width, this.canvas.height);
      gl.uniform4f(this.locWireColor, 0.14, 0.34, 0.84, 0.45);
      for (const e of ordered) {
        const item = prepared.get(e.part.id);
        if (!item) continue;
        gl.bindBuffer(gl.ARRAY_BUFFER, item.cache.posVbo);
        gl.vertexAttribPointer(this.locWirePos, 2, gl.FLOAT, false, 0, 0);
        gl.enableVertexAttribArray(this.locWirePos);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.cache.wireIbo);
        gl.drawElements(gl.LINES, item.cache.wireCount, gl.UNSIGNED_SHORT, 0);
      }
    }

    return true;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    for (const cache of this.caches.values()) {
      gl.deleteTexture(cache.tex);
      gl.deleteBuffer(cache.posVbo);
      gl.deleteBuffer(cache.uvVbo);
      gl.deleteBuffer(cache.ibo);
      gl.deleteBuffer(cache.wireIbo);
    }
    this.caches.clear();
    gl.deleteProgram(this.mainProg);
    gl.deleteProgram(this.wireProg);
  }
}
