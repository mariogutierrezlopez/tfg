"""Conductor de referencia para saber si el agente aporta algo: IDM escrito a mano con la misma observación."""

from __future__ import annotations

import numpy as np

from .action import ACCELERATION
from .observation import decode

ACCEL, BRAKE = 1.8, 2.5


def _idm(speed: float, wanted: float, gap: float, closing: float, headway: float, min_gap: float) -> float:
    space = min_gap + max(0.0, headway * speed + speed * closing / (2 * (ACCEL * BRAKE) ** 0.5))
    return ACCEL * (1 - (speed / wanted) ** 4 - (space / max(gap, 0.1)) ** 2)


def idm_policy(observation: np.ndarray) -> np.ndarray:
    o = decode(observation)
    v, wanted = o["speed"], max(o["recommended_speed"], 1.0)
    a = ACCEL * (1 - (v / wanted) ** 4)
    if o["leader_gap"] < 99:
        a = min(a, _idm(v, wanted, o["leader_gap"], v - o["leader_speed"], 1.4, 2.0))
    if o["must_hold"] > 0.5:
        a = min(a, _idm(v, wanted, o["hold_distance"] + 1, v, 0.6, 1.0))
    lane = 0.0
    if round(o["route_shift"]):
        side = "left" if o["route_shift"] > 0 else "right"
        if o[f"{side}_front_gap"] > 5 and o[f"{side}_rear_gap"] > 8:
            lane = float(np.sign(o["route_shift"]))
    return np.array([np.clip(a / ACCELERATION[1] if a > 0 else -a / ACCELERATION[0], -1, 1), lane], dtype=np.float32)
