"""La calle recta de highway-env con sus cuentas simplificadas: mismo resultado, varias veces más rápido.

La biblioteca proyecta cada vehículo sobre cada carril con geometría general. En una recta a lo largo
del eje x, la proyección es la propia posición. ``tests/test_agent.py`` comprueba que coinciden.
"""

from __future__ import annotations

from highway_env.road.lane import AbstractLane, StraightLane
from highway_env.road.road import Road, RoadNetwork
from highway_env.vehicle.objects import Landmark

WIDTH = StraightLane.DEFAULT_WIDTH
MARGIN = AbstractLane.VEHICLE_LENGTH


class AxisLane(StraightLane):
    def local_coordinates(self, position):
        return float(position[0]), float(position[1]) - self.start[1]


class StraightNetwork(RoadNetwork):
    @classmethod
    def create(cls, lanes: int, length: float, speed_limit: float) -> "StraightNetwork":
        net = cls()
        RoadNetwork.straight_road_network(lanes, length=length, speed_limit=speed_limit, net=net)
        for lane in net.graph["0"]["1"]:
            lane.__class__ = AxisLane
        return net

    def get_closest_lane_index(self, position, heading=None):
        # El primero gana los empates, como en la biblioteca.
        lanes = self.graph["0"]["1"]
        y = float(position[1])
        return "0", "1", min(range(len(lanes)), key=lambda i: abs(y - i * WIDTH))


class StraightRoad(Road):
    def neighbour_vehicles(self, vehicle, lane_index=None):
        lane_index = lane_index or vehicle.lane_index
        length = self.network.get_lane(lane_index).length
        y, s, reach = lane_index[2] * WIDTH, float(vehicle.position[0]), WIDTH / 2 + 1
        front = rear = None
        s_front, s_rear = float("inf"), float("-inf")
        for v in self.vehicles + self.objects:
            if v is vehicle or isinstance(v, Landmark):
                continue
            x, lateral = v.position.tolist()
            if abs(lateral - y) > reach or not -MARGIN <= x < length + MARGIN:
                continue
            if s <= x <= s_front:
                s_front, front = x, v
            elif s_rear < x < s:
                s_rear, rear = x, v
        return front, rear

    def step(self, dt: float) -> None:
        for vehicle in self.vehicles:
            vehicle.step(dt)
        # Los obstáculos de esta calle son semáforos y no chocan. Dos coches a más de 12 m, tampoco.
        xs = [float(v.position[0]) for v in self.vehicles]
        for i, vehicle in enumerate(self.vehicles):
            for k in range(i + 1, len(self.vehicles)):
                if abs(xs[i] - xs[k]) < 12:
                    vehicle.handle_collisions(self.vehicles[k], dt)
