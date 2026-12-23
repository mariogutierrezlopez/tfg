import { Color, DoubleSide, FrontSide, ShaderMaterial, Vector3, type IUniform } from "three";
import { CLASSES } from "../core/scene/classes";

/** Qué se escribe en cada píxel: la imagen, la clase o la distancia. */
export const PASS = { rgb: 0, segmentation: 1, depth: 2 } as const;
export type Pass = keyof typeof PASS;

/** Compartidos por todos los materiales: cambiar de pasada es cambiar un número. */
export const shared: Record<string, IUniform> = {
  uPass: { value: 0 },
  uSun: { value: new Vector3(-0.45, -0.55, 0.72).normalize() },
  uSunlight: { value: 0.42 },
  uFogColor: { value: new Color("#dfe7ee") },
  /** Densidad de la bruma por metro; 0 la quita. */
  uFog: { value: 0 },
  uFacade: { value: 1 },
  uSnow: { value: 0 },
};

const VERTEX = /* glsl */ `
attribute float aPaint;
attribute float aLight;
attribute float iLights;
#ifdef FACADE
attribute vec3 aWall;
varying vec3 vWall;
#endif
varying vec3 vColor;
varying vec3 vNormalW;
varying float vDepth;
varying float vLit;
void main() {
  mat4 m = modelMatrix;
  #ifdef USE_INSTANCING
  m = m * instanceMatrix;
  #endif
  vColor = color;
  #ifdef USE_INSTANCING_COLOR
  vColor = mix(color, instanceColor, aPaint);
  #endif
  // Cada pieza luminosa mira su bit en el estado del objeto.
  vLit = aLight > 0.5 ? (mod(floor(iLights / aLight), 2.0) > 0.5 ? 1.0 : -1.0) : 0.0;
  vNormalW = mat3(m) * normal;
  #ifdef FACADE
  vWall = aWall;
  #endif
  gl_Position = projectionMatrix * viewMatrix * m * vec4(position, 1.0);
  vDepth = gl_Position.w;
}`;

const FRAGMENT = /* glsl */ `
uniform int uPass;
uniform vec3 uClass;
uniform vec3 uSun;
uniform float uSunlight;
uniform vec3 uFogColor;
uniform float uFog;
uniform float uFacade;
uniform float uSnow;
uniform float uFlat;
#ifdef FACADE
varying vec3 vWall;
#endif
varying vec3 vColor;
varying vec3 vNormalW;
varying float vDepth;
varying float vLit;

#ifdef FACADE
/** Ventanas: 1 dentro del hueco. De lejos se funden con la pared para que no parpadeen. */
vec3 facade(vec3 wall) {
  if (vWall.z <= 0.0 || uFacade < 0.5) return wall;
  float floors = (vWall.y - 1.0) / 3.0;
  if (vWall.y > vWall.z - 0.8) return wall * 0.93;
  bool shop = vWall.y < 3.4;
  vec2 cell = shop ? vec2(fract(vWall.x / 5.0), vWall.y / 3.4) : vec2(fract(vWall.x / 2.6), fract(floors));
  vec2 lo = shop ? vec2(0.12, 0.06) : vec2(0.29, 0.24);
  vec2 hi = shop ? vec2(0.88, 0.8) : vec2(0.71, 0.82);
  vec2 blur = max(fwidth(vec2(vWall.x / (shop ? 5.0 : 2.6), vWall.y / 3.2)), vec2(0.004));
  vec2 edge = smoothstep(lo - blur, lo + blur, cell) * (1.0 - smoothstep(hi - blur, hi + blur, cell));
  float inside = edge.x * edge.y;
  float far = clamp(max(blur.x, blur.y) * 2.2, 0.0, 1.0);
  float amount = mix(inside, 0.22, far);
  return mix(wall, shop ? vec3(0.33, 0.37, 0.41) : vec3(0.40, 0.46, 0.52), amount * 0.85);
}
#endif

void main() {
  if (uPass == 1) {
    gl_FragColor = vec4(uClass, 1.0);
    return;
  }
  if (uPass == 2) {
    // Centímetros en dos bytes: hasta 655 m sin perder precisión.
    float cm = min(floor(vDepth * 100.0 + 0.5), 65535.0);
    float high = floor(cm / 256.0);
    gl_FragColor = vec4(high / 255.0, (cm - high * 256.0) / 255.0, 0.0, 1.0);
    return;
  }
  vec3 n = normalize(vNormalW);
  vec3 c = vColor;
  #ifdef FACADE
  c = facade(c);
  #endif
  c = mix(c, vec3(0.95, 0.96, 0.98), uSnow * smoothstep(0.6, 0.9, n.z) * (1.0 - uFlat));
  float light = mix(0.66 + 0.1 * n.z + uSunlight * max(dot(n, uSun), 0.0), 1.0, uFlat);
  c *= light;
  if (vLit > 0.5) c = vColor;
  if (vLit < -0.5) c = vColor * 0.32;
  c = mix(uFogColor, c, exp(-uFog * vDepth));
  gl_FragColor = vec4(c, 1.0);
}`;

export interface MaterialOptions {
  cls: number;
  facade?: boolean;
  /** Pintado en el suelo: sin sombreado y por capas, una encima de otra. */
  ground?: boolean;
  doubleSide?: boolean;
}

export function makeMaterial({ cls, facade, ground, doubleSide }: MaterialOptions): ShaderMaterial {
  const c = new Color().setStyle(CLASSES[cls].color, "").toArray();
  return new ShaderMaterial({
    vertexShader: VERTEX, fragmentShader: FRAGMENT, vertexColors: true, side: doubleSide || ground ? DoubleSide : FrontSide,
    defines: facade ? { FACADE: "" } : {}, depthTest: !ground, depthWrite: !ground,
    uniforms: { ...shared, uClass: { value: new Vector3(...(c as [number, number, number])) }, uFlat: { value: ground ? 1 : 0 } },
  });
}

/** Color sin conversiones: los sombreadores trabajan directamente en sRGB. */
export const rgb = (hex: string): [number, number, number] =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
