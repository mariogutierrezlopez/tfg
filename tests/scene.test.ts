import { describe, expect, it } from "vitest";
import { buildNetwork } from "../src/core/network/build";
import type { OsmExtract } from "../src/core/network/osm";
import { LIGHT } from "../src/core/scene/shapes";
import { buildScene, movingObjects, vehicleLights } from "../src/core/scene/scene";
import { heightOfFloors, packSurroundings, surroundingsFromOverpass, unpackSurroundings, type Surroundings } from "../src/core/scene/surroundings";
import { cross, gallery, ll, readJson, run, toy, vehicle, worldOf } from "./helpers";

const square = (x: number, y: number, size: number) => [ll(x, y), ll(x + size, y), ll(x + size, y + size), ll(x, y + size), ll(x, y)];

describe("edificios y árboles", () => {
  it("se empaquetan sin perder más de un decímetro", () => {
    const extract = cross();
    const { projection } = buildNetwork(extract);
    const packed = packSurroundings(extract.bbox, [{ rings: [square(30, 40, 20)], height: 22, source: "catastro" }], [ll(12, 34)]);
    const { buildings: [b], trees: [t] } = unpackSurroundings(packed, projection);
    expect(b.height).toBe(22);
    expect(b.source).toBe("catastro");
    const xs = b.rings[0].map((p) => p.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(20, 0);
    const expected = projection.toLocal(ll(12, 34));
    expect(Math.hypot(t.x - expected.x, t.y - expected.y)).toBeLessThan(0.15);
  });

  it("la altura sale de height, luego de las plantas y, si no hay nada, de un valor por defecto", () => {
    const node = (id: number, [lon, lat]: [number, number]) => ({ type: "node" as const, id, lon, lat });
    const nodes = square(0, 0, 10).slice(0, 4).map((p, i) => node(i + 1, p));
    const way = (id: number, tags: Record<string, string>) => ({
      type: "way" as const, id, tags: { building: "yes", ...tags }, nodes: [1, 2, 3, 4, 1],
      geometry: [...nodes, nodes[0]].map(({ lat, lon }) => ({ lat, lon })),
    });
    const { buildings } = surroundingsFromOverpass({
      elements: [...nodes, way(10, { height: "17.5 m" }), way(11, { "building:levels": "4" }), way(12, {})],
    });
    expect(buildings.map((b) => b.height)).toEqual([17.5, heightOfFloors(4), null]);
    const packed = packSurroundings(cross().bbox, buildings, []);
    expect(packed.buildings.map((b) => b[0] / 10)[2]).toBeGreaterThan(5);
  });

  it("lo que está encima de la calzada no se dibuja", () => {
    const extract = cross();
    const net = buildNetwork(extract);
    const raw = [[-5, -5], [60, 60]].map(([x, y]) => ({ rings: [square(x, y, 12)], height: 10, source: "osm" as const }));
    expect(buildScene(net, packSurroundings(extract.bbox, raw, [ll(50, 0), ll(80, 80)]))).toMatchObject({
      buildings: { length: 1 }, trees: { length: 1 },
    });
  });

  it.each(["goya", "cuzco", "pozuelo", "rotonda-upm"])("la zona %s trae sus edificios con altura", (id) => {
    const net = buildNetwork(readJson(`public/networks/${id}.json`) as OsmExtract);
    const scene = buildScene(net, readJson(`public/surroundings/${id}.json`) as Surroundings);
    expect(scene.buildings.length).toBeGreaterThan(500);
    expect(scene.buildings.every((b) => b.height > 1 && b.height < 260 && b.rings[0].length >= 3)).toBe(true);
  });
});

describe("objetos de la escena", () => {
  it("cada semáforo del mapa tiene su poste y cada vehículo su objeto", () => {
    const w = gallery("goya");
    run(w, 20);
    const { posts } = buildScene(w.network, null);
    expect(posts.some((p) => p.shape === "signal")).toBe(true);
    expect(new Set(posts.map((p) => p.id)).size).toBe(posts.length);
    expect(movingObjects(w).length).toBe(w.vehicles.length + w.vulnerable.users.length);
  });

  it("enciende el freno al frenar y lo apaga al circular", () => {
    const w = worldOf(toy({ 1: [0, 0], 2: [400, 0] }, [{ id: 1, nodes: [1, 2] }]), [vehicle("a", [20, 0], [390, 0])]);
    run(w, 6);
    const v = w.find("a")!;
    expect(vehicleLights(v, w.time) & LIGHT.brake).toBe(0);
    v.body.accel = -3;
    expect(vehicleLights(v, w.time) & LIGHT.brake).toBe(LIGHT.brake);
  });
});
