import { describe, expect, it } from "vitest";
import { buildNetwork, mustYield } from "../src/core/network/build";
import { extractFromOverpass } from "../src/core/network/osm";
import { findRoute } from "../src/core/network/routing";
import { cycleLength, signalAt } from "../src/core/network/signals";
import { cross, edgeBetween, readJson, toy } from "./helpers";

describe("red de carriles", () => {
  it("lee carriles, sentidos y velocidad de OSM", () => {
    const net = buildNetwork(toy({ 1: [0, 0], 2: [300, 0], 3: [600, 0] }, [
      { id: 1, nodes: [1, 2], tags: { lanes: "3", "lanes:forward": "2", "lanes:backward": "1", maxspeed: "40" } },
      { id: 2, nodes: [2, 3], tags: { oneway: "yes", lanes: "4" } },
    ]));
    expect(edgeBetween(net, 1, 2).lanes).toHaveLength(2);
    expect(edgeBetween(net, 2, 1).lanes).toHaveLength(1);
    expect(edgeBetween(net, 1, 2).speedLimit * 3.6).toBeCloseTo(40);
    expect(edgeBetween(net, 2, 3).lanes).toHaveLength(4);
    expect(() => edgeBetween(net, 3, 2)).toThrow();
  });

  it("cede la calle secundaria cuando OSM no dice nada", () => {
    const net = buildNetwork(cross());
    expect(edgeBetween(net, 4, 2).control).toMatchObject({ kind: "yield", source: "inferred" });
    expect(edgeBetween(net, 1, 2).control.kind).toBe("none");
  });

  it("los cambios del usuario mandan sobre OSM", () => {
    const id = edgeBetween(buildNetwork(cross()), 4, 2).id;
    expect(buildNetwork(cross(), { controls: { [id]: "stop" } }).edges.get(id)!.control).toMatchObject({ kind: "stop", source: "user" });
  });

  it("respeta los giros prohibidos", () => {
    const extract = cross();
    const allowed = buildNetwork(extract);
    expect(findRoute(edgeBetween(allowed, 1, 2), edgeBetween(allowed, 2, 5))).toHaveLength(2);
    const net = buildNetwork({ ...extract, restrictions: [{ kind: "no_left_turn", from: 10, via: 2, to: 20 }] });
    const left = edgeBetween(net, 1, 2).lanes.flatMap((l) => l.outgoing).filter((c) => c.to.edge === edgeBetween(net, 2, 5));
    expect(left).toHaveLength(0);
  });

  it("quien gira a la izquierda cede al que viene de frente", () => {
    const net = buildNetwork(cross());
    const connector = (a: number, b: number, c: number) =>
      edgeBetween(net, a, b).lanes.flatMap((l) => l.outgoing).find((x) => x.to.edge === edgeBetween(net, b, c))!;
    expect(mustYield(connector(1, 2, 5), connector(3, 2, 1))).toBe(true);
    expect(mustYield(connector(3, 2, 1), connector(1, 2, 5))).toBe(false);
  });
});

describe("semáforos", () => {
  it("el ciclo pasa por verde, ámbar y rojo", () => {
    const timing = { green: [20, 10], yellow: 3, allRed: 2, offset: 0 };
    expect(cycleLength(timing)).toBe(40);
    expect(signalAt(timing, 0, 5)).toEqual({ state: "green", remaining: 15 });
    expect(signalAt(timing, 0, 21).state).toBe("yellow");
    expect(signalAt(timing, 1, 21)).toEqual({ state: "red", remaining: 4 });
    expect(signalAt(timing, 1, 26).state).toBe("green");
  });

  it.each(["goya", "cuzco", "pozuelo", "rotonda-upm"])("en %s nunca están en verde a la vez dos accesos perpendiculares", (id) => {
    const net = buildNetwork(readJson(`public/networks/${id}.json`));
    for (const c of net.controllers.values()) {
      for (let t = 0; t < cycleLength(c.timing); t++) {
        const open = c.phases.filter((_, p) => signalAt(c.timing, p, t).state !== "red");
        expect(open.length).toBeLessThanOrEqual(1);
      }
      for (const phase of c.phases) {
        for (const a of phase) for (const b of phase) {
          const angle = Math.abs(Math.sin(net.edges.get(a)!.headingOut - net.edges.get(b)!.headingOut));
          expect(angle).toBeLessThan(0.75);
        }
      }
    }
  });
});

it("convierte la respuesta de Overpass", () => {
  const extract = extractFromOverpass({
    elements: [
      { type: "node", id: 1, lat: 40, lon: -3, tags: { highway: "stop", note: "x" } },
      { type: "way", id: 5, nodes: [1, 2], tags: { highway: "primary", surface: "asphalt" } },
      { type: "way", id: 6, nodes: [1, 2], tags: { highway: "primary", access: "no" } },
      { type: "relation", id: 9, tags: { restriction: "no_u_turn" }, members: [
        { type: "way", ref: 5, role: "from" }, { type: "node", ref: 1, role: "via" }, { type: "way", ref: 5, role: "to" }] },
    ],
  }, [0, 0, 1, 1]);
  expect(extract.nodes[0].tags).toEqual({ highway: "stop" });
  expect(extract.ways).toEqual([{ id: 5, nodes: [1, 2], tags: { highway: "primary" } }]);
  expect(extract.restrictions).toEqual([{ kind: "no_u_turn", from: 5, via: 1, to: 5 }]);
});

it("en una bifurcación se llega a la calle principal desde todos los carriles", () => {
  const fork = toy(
    { 1: [-200, 0], 2: [0, 0], 3: [200, 30], 4: [200, -10] },
    [
      { id: 10, nodes: [1, 2], tags: { oneway: "yes", lanes: "2" } }, { id: 20, nodes: [2, 3], tags: { oneway: "yes", lanes: "3" } },
      { id: 30, nodes: [2, 4], tags: { oneway: "yes", lanes: "1", highway: "residential" } },
    ],
  );
  const net = buildNetwork(fork);
  const lanesTo = (to: number) => edgeBetween(net, 1, 2).lanes.filter((l) => l.outgoing.some((c) => c.to.edge === edgeBetween(net, 2, to))).map((l) => l.index);
  expect(lanesTo(3)).toEqual([0, 1]);
  expect(lanesTo(4)).toEqual([0]);
});
