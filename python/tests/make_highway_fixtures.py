"""Genera tests/fixtures/highway-env.json con valores de la librería highway-env original.

    python tests/make_highway_fixtures.py
"""

import json
from pathlib import Path

import highway_env
import numpy as np
from highway_env.envs.common.observation import KinematicObservation
from highway_env.road.road import Road, RoadNetwork
from highway_env.vehicle.behavior import IDMVehicle

rng = np.random.default_rng(0)
road = Road(network=RoadNetwork.straight_road_network(3, speed_limit=30), np_random=np.random.RandomState(0))

acceleration = []
for i in range(60):
    speed, target = float(rng.uniform(0, 35)), float(rng.uniform(3, 35))
    ego = IDMVehicle(road, [0, 0], 0, speed, target_speed=target)
    case = {"speed": speed, "target": target}
    front = None
    if i % 3:
        case["distance"], case["frontSpeed"] = float(rng.uniform(6, 90)), float(rng.uniform(0, 35))
        front = IDMVehicle(road, [case["distance"], 0], 0, case["frontSpeed"])
    # Sin límite en el carril: la réplica recibe ya la velocidad objetivo.
    ego.lane.speed_limit = None
    case["expected"] = float(ego.acceleration(ego, front))
    acceleration.append(case)


class Env:
    """Lo mínimo que necesita KinematicObservation."""

    PERCEPTION_DISTANCE = 200

    def __init__(self, road, vehicle):
        self.road, self.vehicle = road, vehicle


kinematics = []
for _ in range(10):
    scene = Road(network=RoadNetwork.straight_road_network(3, speed_limit=30), np_random=np.random.RandomState(0))
    lane, speed = int(rng.integers(0, 3)), float(rng.uniform(5, 30))
    ego = IDMVehicle(scene, [1000, 4 * lane], 0, speed)
    scene.vehicles.append(ego)
    others = []
    for k in range(3):
        x, other_lane, v = float(rng.uniform(15 + 40 * k, 45 + 40 * k)), int(rng.integers(0, 3)), float(rng.uniform(5, 30))
        scene.vehicles.append(IDMVehicle(scene, [1000 + x, 4 * other_lane], 0, v))
        others.append({"x": x, "lane": other_lane, "speed": v})
    matrix = KinematicObservation(Env(scene, ego), vehicles_count=5).observe()
    kinematics.append({"lane": lane, "lanes": 3, "speed": speed, "others": others, "expected": matrix.tolist()})

out = Path(__file__).resolve().parents[2] / "tests/fixtures/highway-env.json"
out.write_text(json.dumps({"version": highway_env.__version__, "acceleration": acceleration, "kinematics": kinematics}, indent=1) + "\n")
print(out, kinematics[0])
