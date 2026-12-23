import json
from pathlib import Path

import numpy as np
import pytest
from gymnasium.utils.env_checker import check_env

from agent.action import decode_action
from agent.avenue import AvenueEnv
from agent.baseline import idm_policy
from agent.observation import FEATURES, NAMES, decode, encode
from agent.reward import Outcome, reward

FIXTURE = Path(__file__).resolve().parents[2] / "tests/fixtures/observation-v1.json"


def calm(**changes):
    o = dict.fromkeys(NAMES, 0.0)
    o |= {"speed": 10, "recommended_speed": 10, "speed_limit": 13.9, "leader_gap": 100, "hold_distance": 100, "junction_distance": 100}
    return o | changes


def go(**changes):
    return Outcome(**({"acceleration": 0.0, "previous_acceleration": 0.0} | changes))


def test_el_vector_es_el_del_navegador():
    data = json.loads(FIXTURE.read_text())
    assert [tuple(f) for f in data["features"]] == [(n, s) for n, s in FEATURES]
    for sample in data["samples"]:
        np.testing.assert_allclose(encode(sample["physical"]), sample["vector"], atol=1e-6)


def test_codificar_y_descodificar():
    o = calm(speed=8.0, leader_gap=20.0)
    assert decode(encode(o)) == pytest.approx(o, abs=1e-4)
    with pytest.raises(ValueError):
        encode({"speed": 1.0})


@pytest.mark.parametrize("action,expected", [((1, 0), (3, 0)), ((-1, 0.6), (-5, 1)), ((0.5, -0.6), (1.5, -1)), ((9, 0.5), (3, 0))])
def test_accion(action, expected):
    assert decode_action(np.array(action)) == pytest.approx(expected)


def test_la_recompensa_ordena_lo_que_importa():
    base = reward(calm(), go())
    assert base == pytest.approx(0.1)
    assert reward(calm(speed=5), go()) < base
    assert reward(calm(speed=13), go()) < base
    assert reward(calm(), go(lane_change=True)) < base
    assert reward(calm(route_shift=1, route_shift_distance=200), go(lane_change=True)) == pytest.approx(base)
    assert reward(calm(route_shift=1, route_shift_distance=20), go()) < reward(calm(route_shift=1, route_shift_distance=80), go()) < base
    assert reward(calm(), go(acceleration=-5, previous_acceleration=-5)) < base
    # Esperar en rojo no cuesta; saltárselo, mucho.
    assert reward(calm(speed=0, must_hold=1, hold_distance=1), go()) == pytest.approx(base)
    assert reward(calm(speed=0), go()) == pytest.approx(0)
    assert reward(calm(), go(crashed=True)) < reward(calm(), go(infractions=1)) < 0 and reward(calm(), go(missed_exit=True)) < 0


def test_la_avenida_cumple_la_interfaz_y_es_reproducible():
    env = AvenueEnv()
    check_env(env, skip_render_check=True)

    def run():
        out = [env.reset(seed=5)[0]]
        for _ in range(150):
            out.append(env.step(np.array([0.2, 0.0], dtype=np.float32))[0])
        return np.array(out)

    np.testing.assert_array_equal(run(), run())


def test_la_calle_simplificada_da_lo_mismo_que_la_de_highway_env(monkeypatch):
    from highway_env.road.lane import StraightLane
    from highway_env.road.road import Road, RoadNetwork

    from agent import straight

    def run(seed):
        env = AvenueEnv()
        obs, _ = env.reset(seed=seed)
        out = [obs]
        for i in range(250):
            action = np.array([np.sin(i / 9), np.cos(i / 23)], dtype=np.float32)
            obs, _, terminated, _, _ = env.step(action)
            out.append(obs)
            out.append(np.concatenate([v.position for v in env.road.vehicles]))
            if terminated:
                break
        return np.concatenate(out)

    fast = [run(seed) for seed in (1, 7, 11)]
    monkeypatch.setattr(straight.AxisLane, "local_coordinates", StraightLane.local_coordinates)
    monkeypatch.setattr(straight.StraightNetwork, "get_closest_lane_index", RoadNetwork.get_closest_lane_index)
    monkeypatch.setattr(straight.StraightRoad, "neighbour_vehicles", Road.neighbour_vehicles)
    monkeypatch.setattr(straight.StraightRoad, "step", Road.step)
    for a, b in zip(fast, [run(seed) for seed in (1, 7, 11)]):
        np.testing.assert_allclose(a, b, atol=1e-6)


def test_quien_respeta_las_normas_no_comete_infracciones_y_acelerar_siempre_si():
    def infractions(policy):
        env, found = AvenueEnv(), 0
        for seed in range(6):
            obs, _ = env.reset(seed=seed)
            done = False
            while not done:
                obs, _, terminated, truncated, info = env.step(policy(obs))
                found += len(info["infractions"]) + info["crashed"]
                done = terminated or truncated
        return found

    assert infractions(idm_policy) == 0
    assert infractions(lambda _: np.array([1.0, 0.0], dtype=np.float32)) > 3


def test_las_calles_usan_la_misma_observacion():
    streets = pytest.importorskip("agent.streets")
    env = streets.StreetsEnv(max_time=20)
    obs, info = env.reset(seed=3)
    for _ in range(100):
        obs, r, terminated, truncated, info = env.step(idm_policy(obs))
        o = decode(obs)
        assert o["speed"] == pytest.approx(info["speed"], abs=1e-3)
        assert o["recommended_speed"] == pytest.approx(info["recommended_speed"], abs=1e-3)
        assert o["route_shift"] == pytest.approx(info["route_shift"], abs=1e-3)
        assert (o["must_hold"] > 0.5) == (info["hold_distance"] is not None)
        assert np.isfinite(r)
        if terminated or truncated:
            break
    env.close()
