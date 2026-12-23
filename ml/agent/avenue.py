"""Avenida urbana sobre highway-env, con lo que la biblioteca no trae: semáforos, cedas, stops y desvíos.

Los demás coches son ``IDMVehicle`` de highway-env (IDM y MOBIL). Cada episodio sortea carriles,
límite, densidad, cruces y tramos lentos, para que el agente no se aprenda una calle concreta.

Signos: en highway-env la ``y`` crece hacia la derecha y el carril 0 es el izquierdo; en la
observación es al revés, como en el navegador.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from highway_env.envs.common.abstract import AbstractEnv
from highway_env.envs.common.action import ActionType
from highway_env.vehicle.behavior import IDMVehicle
from highway_env.vehicle.controller import ControlledVehicle
from highway_env.vehicle.kinematics import Vehicle
from highway_env.vehicle.objects import Obstacle
from gymnasium import spaces

from .action import DT, decode_action
from .observation import FAR, SIZE, encode
from .reward import Outcome, reward
from .straight import StraightNetwork, StraightRoad

LENGTH = 900.0
#: Se entra en marcha y se acaba antes del final de la calle.
START, GOAL = 40.0, 760.0
LANE_CHANGE_PAUSE = 2.5
YELLOW = 3.0
#: Se para medio metro antes de la línea, como en el navegador.
LINE_MARGIN = 0.6


@dataclass
class Junction:
    """Línea de detención y la señal que la regula."""

    s: float
    kind: str  # "signal", "stop", "yield" o "none"
    green: float = 25.0
    red: float = 25.0
    offset: float = 0.0
    #: Intervalos en los que pasa alguien con prioridad.
    busy: list[tuple[float, float]] = field(default_factory=list)
    turn: int = 0
    barriers: list[Obstacle] = field(default_factory=list)
    served: bool = False

    def signal(self, time: float) -> tuple[str, float]:
        t = (time + self.offset) % (self.green + YELLOW + self.red)
        if t < self.green:
            return "green", self.green - t
        if t < self.green + YELLOW:
            return "yellow", self.green + YELLOW - t
        return "red", self.green + YELLOW + self.red - t

    def next_conflict(self, time: float) -> tuple[float, bool]:
        """Segundos hasta que llega quien tiene prioridad, y si ya está en el cruce."""
        for start, end in self.busy:
            if time < end:
                return max(start - time, 0.0), start <= time
        return 20.0, False


class Driver(IDMVehicle):
    """El IDM de highway-env con aceleraciones de ciudad."""

    ACC_MAX = 5.0
    COMFORT_ACC_MAX = 1.8
    COMFORT_ACC_MIN = -2.5
    DISTANCE_WANTED = 2.0 + Vehicle.LENGTH
    TIME_WANTED = 1.3

    def step(self, dt: float):
        super().step(dt)
        self.speed = max(self.speed, 0.0)


class Ego(ControlledVehicle):
    """Obedece la aceleración del agente; el volante lo lleva el control lateral de highway-env."""

    acceleration = 0.0

    def act(self, action=None):
        if isinstance(action, dict):
            self.acceleration = action["acceleration"]
            if action["lane"]:
                _from, _to, i = self.target_lane_index
                i -= action["lane"]
                if 0 <= i < len(self.road.network.graph[_from][_to]):
                    self.target_lane_index = (_from, _to, i)
        self.follow_road()
        # Nunca marcha atrás.
        a = max(self.acceleration, -self.speed / DT)
        steering = self.steering_control(self.target_lane_index) if self.speed > 0.1 else 0.0
        Vehicle.act(self, {"acceleration": a, "steering": steering})

    def step(self, dt: float):
        super().step(dt)
        self.speed = max(self.speed, 0.0)


class AgentAction(ActionType):
    def space(self) -> spaces.Space:
        return spaces.Box(-1.0, 1.0, (2,), np.float32)

    @property
    def vehicle_class(self):
        return Ego

    def act(self, action) -> None:
        acceleration, lane = decode_action(action)
        self.controlled_vehicle.act({"acceleration": acceleration, "lane": self.env.allow_lane_change(lane)})


class AvenueObservation:
    """Interfaz de ``ObservationType`` con el vector del navegador."""

    def __init__(self, env: "AvenueEnv"):
        self.env = env

    def space(self) -> spaces.Space:
        return spaces.Box(-1.0, 1.0, (SIZE,), np.float32)

    def observe(self) -> np.ndarray:
        self.env.physical = self.env.look()
        return encode(self.env.physical)


class AvenueEnv(AbstractEnv):
    @classmethod
    def default_config(cls) -> dict:
        return {
            **super().default_config(), "simulation_frequency": round(1 / DT), "policy_frequency": round(1 / DT),
            "duration": 90.0, "max_vehicles": 26, "neighbour_vehicles_connected_lanes": False,
        }

    def define_spaces(self) -> None:
        self.action_type = AgentAction(self)
        self.observation_type = AvenueObservation(self)
        self.action_space = self.action_type.space()
        self.observation_space = self.observation_type.space()

    # --- Escena ---

    def _reset(self) -> None:
        rng = self.np_random
        self.lanes = int(rng.choice([1, 2, 3, 4], p=[0.2, 0.3, 0.3, 0.2]))
        self.limit = float(rng.choice([30, 40, 50, 70], p=[0.25, 0.1, 0.5, 0.15])) / 3.6
        self.factor = rng.uniform(0.9, 1.0)
        network = StraightNetwork.create(self.lanes, length=LENGTH, speed_limit=self.limit)
        self.road = StraightRoad(network, np_random=rng)
        self.lane_at = [network.get_lane(("0", "1", i)) for i in range(self.lanes)]
        self.junctions = self._make_junctions()
        self.zones = self._make_zones()
        self._plan_exit()
        self._make_vehicles()
        self.changed_at = -10.0
        self.lane_change = self.missed = False
        self.violations: list[str] = []
        self.previous_acceleration = 0.0
        self.hold: tuple[float, str] | None = None
        self.physical: dict[str, float] = {}

    def _make_junctions(self) -> list[Junction]:
        rng, out = self.np_random, []
        s = START + rng.uniform(40, 160)
        while s < GOAL - 20:
            kind = str(rng.choice(["signal", "yield", "stop", "none"], p=[0.55, 0.25, 0.1, 0.1]))
            j = Junction(s, kind, *rng.uniform(12, 40, 2), rng.uniform(0, 80), turn=int(rng.choice([-1, 0, 1], p=[0.15, 0.7, 0.15])))
            if kind in ("yield", "stop"):
                t = rng.uniform(0, 8)
                while t < self.config["duration"]:
                    length = rng.uniform(1.5, 5)
                    j.busy.append((t, t + length))
                    t += length + rng.exponential(9) + 2.5
            out.append(j)
            s += rng.uniform(60, 220)
        return out

    def _make_zones(self) -> list[tuple[float, float, float, float]]:
        """Curvas: tramos con velocidad aconsejada menor. (inicio, fin, velocidad, curvatura)"""
        rng, zones = self.np_random, []
        for j in self.junctions:
            if j.turn:  # Girar en el cruce obliga a ir despacio.
                v = rng.uniform(4, 7.5)
                zones.append((j.s + 2, j.s + rng.uniform(10, 20), v, j.turn * 2.1 / v**2))
        for _ in range(rng.integers(0, 3)):
            s, v = rng.uniform(START + 60, GOAL), rng.uniform(5, 13)
            zones.append((s, s + rng.uniform(15, 50), v, rng.choice([-1, 1]) * 2.1 / v**2))
        return zones

    def _plan_exit(self) -> None:
        """Un desvío que obliga a estar en un carril concreto al llegar a él."""
        rng = self.np_random
        self.exit = None
        if self.lanes > 1 and rng.random() < 0.6:
            self.exit = (rng.uniform(START + 150, GOAL - 20), int(rng.integers(self.lanes)))

    def _make_vehicles(self) -> None:
        rng = self.np_random
        lane = int(rng.integers(self.lanes))
        speed = rng.uniform(0, self.limit * 0.9)
        self.controlled_vehicles = [Ego(self.road, self.lane_at[lane].position(START, 0), 0.0, speed, target_speed=speed)]
        self.road.vehicles.extend(self.controlled_vehicles)
        spacing = rng.uniform(14, 90)
        for i in range(self.lanes):
            s = rng.uniform(5, 5 + spacing)
            while s < LENGTH - 60 and len(self.road.vehicles) < self.config["max_vehicles"]:
                if i != lane or abs(s - START) > 14 + speed:
                    v = Driver(self.road, self.lane_at[i].position(s, 0), 0.0, rng.uniform(0.3, 0.9) * self.limit)
                    v.target_speed = self.limit * rng.uniform(0.75, 1.0)
                    self.road.vehicles.append(v)
                s += spacing * rng.uniform(0.6, 1.6) + 8

    # --- Paso ---

    @property
    def s(self) -> float:
        return float(self.vehicle.position[0])

    @property
    def front(self) -> float:
        return self.s + self.vehicle.LENGTH / 2

    def allow_lane_change(self, lane: int) -> int:
        """Igual que el navegador: un cambio cada vez y con 2,5 s entre uno y otro."""
        self.lane_change = False
        v = self.vehicle
        target = v.target_lane_index[2] - lane
        if not lane or not 0 <= target < self.lanes or v.lane_index != v.target_lane_index or self.time - self.changed_at < LANE_CHANGE_PAUSE:
            return 0
        self.changed_at, self.lane_change = self.time, True
        return lane

    def _simulate(self, action=None) -> None:
        before, hold = self.front, self.hold
        self.previous_acceleration = self.vehicle.acceleration
        self._update_barriers()
        super()._simulate(action)
        self.violations, self.missed = [], False
        for j in self.junctions:
            if before <= j.s < self.front:
                self._cross(j, hold)
        if self.exit and before <= self.exit[0] < self.front:
            self.missed = self.vehicle.target_lane_index[2] != self.exit[1]

    def _cross(self, j: Junction, hold) -> None:
        if j.kind == "signal" and j.signal(self.time)[0] == "red" and j.signal(self.time - 0.5)[0] == "red":
            self.violations.append("red-light")
        elif j.kind == "stop" and not j.served:
            self.violations.append("stop-skipped")
        elif hold and hold[1] == "yield" and hold[0] < 1.5 and self.vehicle.speed > 1:
            self.violations.append("priority")

    def _update_barriers(self) -> None:
        """Un semáforo en rojo es, para los demás coches, un obstáculo parado en la línea."""
        for j in self.junctions:
            red = j.kind == "signal" and j.signal(self.time)[0] == "red"
            if red and not j.barriers:
                for lane in self.lane_at:
                    # El hueco del IDM se mide entre centros y ya cuenta la longitud del vehículo.
                    barrier = Obstacle(self.road, lane.position(j.s + Vehicle.LENGTH / 2, 0))
                    barrier.collidable = barrier.solid = barrier.check_collisions = False
                    j.barriers.append(barrier)
                self.road.objects.extend(j.barriers)
            elif not red and j.barriers:
                self.road.objects = [o for o in self.road.objects if o not in j.barriers]
                j.barriers = []

    # --- Lo que ve el agente ---

    def look(self) -> dict[str, float]:
        v, speed = self.vehicle, float(self.vehicle.speed)
        lane = v.target_lane_index[2]
        gaps = {i: self._gaps(i) for i in (lane - 1, lane, lane + 1) if 0 <= i < self.lanes}
        front, _, front_speed = gaps[lane]
        side = lambda i, k: gaps[i][k] if i in gaps else FAR
        junction, self.hold = self._rules(speed)
        shift, shift_distance = 0, 300.0
        if self.exit and self.front < self.exit[0]:
            shift = lane - self.exit[1]
            shift_distance = min(self.exit[0] - self.front, 300.0) if shift else 300.0
        curve = next((c for a, b, _, c in self.zones if a <= self.s + 10 <= b), 0.0)
        return {
            "speed": speed, "accel": max(v.acceleration, -5.0) if speed > 0 else 0.0,
            "speed_limit": self.limit, "recommended_speed": self.recommended(speed),
            "lane_index": self.lanes - 1 - lane, "lane_count": self.lanes,
            "lateral_offset": float(self.lane_at[lane].position(0, 0)[1] - v.position[1]),
            "heading_error": -float(v.heading), "curvature": curve,
            "leader_gap": front, "leader_speed": front_speed if front < FAR else self.limit,
            "left_exists": float(lane > 0), "left_front_gap": side(lane - 1, 0), "left_rear_gap": side(lane - 1, 1),
            "right_exists": float(lane < self.lanes - 1), "right_front_gap": side(lane + 1, 0), "right_rear_gap": side(lane + 1, 1),
            **junction,
            "must_hold": float(self.hold is not None), "hold_distance": min(self.hold[0], FAR) if self.hold else FAR,
            "route_shift": float(shift), "route_shift_distance": shift_distance,
        }

    def _gaps(self, lane: int) -> tuple[float, float, float]:
        """Hueco delante, hueco detrás y velocidad del de delante, en un carril."""
        y = self.lane_at[lane].position(0, 0)[1]
        front, rear, front_speed = FAR, FAR, 0.0
        for u in self.road.vehicles:
            if u is self.vehicle or abs(u.position[1] - y) > 2.6:
                continue
            d = float(u.position[0]) - self.s
            gap = max(abs(d) - (u.LENGTH + self.vehicle.LENGTH) / 2, 0.0)
            if d >= 0 and gap < front:
                front, front_speed = gap, float(u.speed)
            elif d < 0 and gap < rear:
                rear = gap
        return front, rear, front_speed

    def _rules(self, speed: float) -> tuple[dict[str, float], tuple[float, str] | None]:
        """Próximo cruce y, si las normas obligan a parar, a cuántos metros."""
        view = {
            "junction_distance": FAR, "signal_red": 0.0, "signal_yellow": 0.0, "signal_remaining": 0.0, "is_stop": 0.0,
            "is_yield": 0.0, "enters_roundabout": 0.0, "conflict_time": 20.0, "conflict_occupied": 0.0,
            "turn_left": 0.0, "turn_right": 0.0,
        }
        j = next((j for j in self.junctions if j.s >= self.front), None)
        # El navegador compone la trayectoria hasta 7 s por delante.
        if j is None or j.s - self.front > np.clip(7 * speed, 55, 170):
            return view, None
        d = max(j.s - self.front - LINE_MARGIN, 0.0)
        view["junction_distance"] = min(d, FAR)
        view["turn_left"], view["turn_right"] = float(j.turn > 0), float(j.turn < 0)
        relevant = d < max(18.0, speed**2 / 3.6 + 1.5 * speed + 8)
        braking = speed**2 / (2 * max(d, 0.1))
        if j.kind == "signal":
            state, remaining = j.signal(self.time)
            view["signal_red"], view["signal_yellow"] = float(state == "red"), float(state == "yellow")
            view["signal_remaining"] = remaining
            return view, (d, "red") if state == "red" or (state == "yellow" and braking < 3.2) else None
        view["is_stop"], view["is_yield"] = float(j.kind == "stop"), float(j.kind == "yield")
        wait, occupied = j.next_conflict(self.time)
        view["conflict_time"], view["conflict_occupied"] = min(wait, 20.0), float(occupied)
        if not relevant or j.kind == "none":
            return view, None
        if j.kind == "stop" and not j.served:
            j.served = speed < 0.3 and d < 3
            if not j.served:
                return view, (d, "stop")
        # Hace falta que dé tiempo a cruzar antes de que llegue quien tiene prioridad.
        return view, (d, "yield") if (occupied or wait < 3.5) and braking < 5.5 else None

    def recommended(self, speed: float) -> float:
        """Máxima velocidad actual que permite llegar con comodidad a cada curva."""
        best = self.limit * self.factor
        for start, end, v, _ in self.zones:
            if self.s < end:
                best = min(best, float(np.sqrt(v**2 + 2 * 2.0 * max(start - self.s, 0.0))))
        return best

    # --- Resultado ---

    def _reward(self, action) -> float:
        return reward(self.physical, self.outcome())

    def outcome(self) -> Outcome:
        return Outcome(
            acceleration=self.vehicle.acceleration, previous_acceleration=self.previous_acceleration,
            crashed=self.vehicle.crashed or not self.vehicle.on_road, infractions=len(self.violations),
            missed_exit=self.missed, lane_change=self.lane_change,
        )

    def _is_terminated(self) -> bool:
        return self.vehicle.crashed or not self.vehicle.on_road or self.s > GOAL

    def _is_truncated(self) -> bool:
        return self.time >= self.config["duration"]

    def _info(self, obs, action=None) -> dict:
        return {
            "speed": float(self.vehicle.speed), "crashed": bool(self.vehicle.crashed), "off_road": not self.vehicle.on_road,
            "arrived": self.s > GOAL, "infractions": list(self.violations), "missed_exit": self.missed,
            "acceleration": self.vehicle.acceleration, "intervened": False,
        }
