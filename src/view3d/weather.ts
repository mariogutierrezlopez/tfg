import { BufferAttribute, BufferGeometry, LineSegments, Points, ShaderMaterial, Vector3 } from "three";
import type { Weather } from "../core/vehicle/types";

const DROPS = 1600;
const FLAKES = 2200;

const BODY = /* glsl */ `
uniform vec3 uEye;
uniform float uSize;
uniform float uTime;
vec3 place(vec3 seed, vec3 speed) {
  vec3 p = seed * uSize + speed * uTime;
  return mod(p - uEye + uSize * 0.5, uSize) - uSize * 0.5 + uEye;
}`;

/** Gotas y copos en un cubo que acompaña a la cámara. Es un adorno: no entra en los sensores. */
export class Precipitation {
  readonly rain: LineSegments;
  readonly snow: Points;
  private readonly uniforms = { uEye: { value: new Vector3() }, uSize: { value: 40 }, uTime: { value: 0 }, uPixels: { value: 800 } };

  constructor() {
    const seeds = (n: number, repeat: number) => {
      const a = new Float32Array(n * repeat * 3);
      const end = new Float32Array(n * repeat);
      for (let i = 0; i < n; i++) {
        const s = [Math.random(), Math.random(), Math.random()];
        for (let k = 0; k < repeat; k++) {
          a.set(s, (i * repeat + k) * 3);
          end[i * repeat + k] = k;
        }
      }
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(a, 3));
      g.setAttribute("aEnd", new BufferAttribute(end, 1));
      return g;
    };
    const base = { transparent: true, depthWrite: false, uniforms: this.uniforms };
    this.rain = new LineSegments(seeds(DROPS, 2), new ShaderMaterial({
      ...base,
      vertexShader: `${BODY} attribute float aEnd; void main() { vec3 p = place(position, vec3(1.0, 0.5, -11.0)); p.z += aEnd * uSize * 0.014; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); }`,
      fragmentShader: "void main() { gl_FragColor = vec4(0.78, 0.84, 0.9, 0.32); }",
    }));
    this.snow = new Points(seeds(FLAKES, 1), new ShaderMaterial({
      ...base,
      vertexShader: `${BODY} uniform float uPixels; void main() { vec3 p = place(position, vec3(0.5, 0.3, -1.3)); p.x += sin(uTime + position.y * 40.0) * 0.3; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); gl_PointSize = clamp(uPixels * uSize * 0.0016 / gl_Position.w, 1.5, 9.0); }`,
      fragmentShader: "void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(1.0, 1.0, 1.0, 0.75); }",
    }));
    for (const o of [this.rain, this.snow]) {
      o.frustumCulled = false;
      o.renderOrder = 10;
    }
  }

  update(weather: Weather | null, eye: Vector3, pixels: number, now: number) {
    this.rain.visible = weather === "rain";
    this.snow.visible = weather === "snow";
    this.uniforms.uEye.value.copy(eye);
    // Desde lo alto las gotas cercanas no se verían: el cubo crece con la altura.
    this.uniforms.uSize.value = Math.max(36, eye.z * 0.7);
    this.uniforms.uTime.value = ((now / 1000) % 3600) * (this.uniforms.uSize.value / 36);
    this.uniforms.uPixels.value = pixels;
  }

  dispose() {
    for (const o of [this.rain, this.snow]) {
      o.geometry.dispose();
      (o.material as ShaderMaterial).dispose();
    }
  }
}
