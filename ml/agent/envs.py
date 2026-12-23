from __future__ import annotations

import gymnasium as gym


def make(kind: str, **kwargs) -> gym.Env:
    # Cada entorno se importa al usarlo: la avenida no necesita Node ni las calles highway-env.
    if kind == "avenue":
        from .avenue import AvenueEnv
        return AvenueEnv(**kwargs)
    if kind == "streets":
        from .streets import StreetsEnv
        return StreetsEnv(**kwargs)
    raise ValueError(f"Entorno desconocido: {kind}")
