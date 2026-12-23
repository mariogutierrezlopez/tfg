"""Vector ``tfg-sim/obs@1``: el mismo, en el mismo orden y con la misma escala, que ve el navegador.

La definición original está en ``src/core/drivers/observation.ts``. ``tests/observation.test.ts`` y
``ml/tests/test_agent.py`` comparan ambas: si una cambia sin la otra, fallan.
"""

from __future__ import annotations

import numpy as np

#: Lo que no existe (sin vehículo delante, sin cruce) vale esta distancia, en metros.
FAR = 100.0

#: (nombre, divisor). El resultado se acota a [-1, 1].
FEATURES: list[tuple[str, float]] = [
    ("speed", 40), ("accel", 8), ("speed_limit", 40), ("recommended_speed", 40),
    ("lane_index", 5), ("lane_count", 5), ("lateral_offset", 4), ("heading_error", 1), ("curvature", 0.2),
    ("leader_gap", FAR), ("leader_speed", 40),
    ("left_exists", 1), ("left_front_gap", FAR), ("left_rear_gap", FAR),
    ("right_exists", 1), ("right_front_gap", FAR), ("right_rear_gap", FAR),
    ("junction_distance", FAR), ("signal_red", 1), ("signal_yellow", 1), ("signal_remaining", 60),
    ("is_stop", 1), ("is_yield", 1), ("enters_roundabout", 1), ("conflict_time", 20), ("conflict_occupied", 1),
    ("must_hold", 1), ("hold_distance", FAR), ("turn_left", 1), ("turn_right", 1),
    ("route_shift", 4), ("route_shift_distance", 300),
]
NAMES = [name for name, _ in FEATURES]
SCALES = np.array([scale for _, scale in FEATURES], dtype=np.float64)
SIZE = len(FEATURES)
INDEX = {name: i for i, name in enumerate(NAMES)}


def encode(values: dict[str, float]) -> np.ndarray:
    """De magnitudes físicas al vector de la red."""
    if values.keys() != INDEX.keys():
        raise ValueError(f"Características que no encajan: {sorted(values.keys() ^ INDEX.keys())}")
    raw = np.array([values[name] for name in NAMES], dtype=np.float64)
    return np.clip(raw / SCALES, -1.0, 1.0).astype(np.float32)


def decode(vector: np.ndarray) -> dict[str, float]:
    """De vuelta a magnitudes físicas; las que superaban la escala quedan en su límite."""
    return dict(zip(NAMES, (np.asarray(vector, dtype=np.float64) * SCALES).tolist()))
