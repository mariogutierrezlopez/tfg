"""Acción ``continuous`` de ``tfg-sim/onnx@1``: [aceleración, carril], ambos en [-1, 1]."""

from __future__ import annotations

import numpy as np

#: Aceleración que corresponde a -1 y a +1, m/s².
ACCELERATION = (-5.0, 3.0)
#: Segundos entre dos decisiones. Es el ritmo del navegador.
DT = 0.1


def decode_action(action: np.ndarray) -> tuple[float, int]:
    """Devuelve la aceleración en m/s² y el cambio de carril (+1 izquierda, -1 derecha)."""
    a, lane = np.clip(np.asarray(action, dtype=np.float64).reshape(-1), -1.0, 1.0)
    acceleration = a * ACCELERATION[1] if a >= 0 else -a * ACCELERATION[0]
    return float(acceleration), 1 if lane > 0.5 else -1 if lane < -0.5 else 0
