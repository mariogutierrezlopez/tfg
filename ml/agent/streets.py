"""Las calles de la aplicación (Goya, Cuzco, Pozuelo y la glorieta de la UPM) con la recompensa del agente.

Usa el mismo núcleo que el navegador, ejecutado con Node a través de ``tfg_sim``: la física, los
semáforos, los peatones y la observación son los de la aplicación, sin copiar nada.
"""

from __future__ import annotations

import gymnasium as gym
import numpy as np
from tfg_sim.env import PUBLIC, TfgSimEnv

from .action import decode_action
from .observation import NAMES, SIZE, decode
from .reward import Outcome, reward

SCENARIOS = ("goya", "cuzco", "pozuelo", "rotonda-upm")


class StreetsEnv(gym.Env):
    metadata = {"render_modes": []}

    def __init__(self, scenarios=SCENARIOS, supervised: bool = False, max_time: float = 120.0, flow=(300, 1500)):
        self.sim = TfgSimEnv(scenarios[0], supervised=supervised, max_time=max_time)
        if self.sim.features != NAMES:
            raise RuntimeError("La observación del simulador ha cambiado: actualiza agent/observation.py.")
        self.scenarios, self.flow = scenarios, flow
        self.observation_space = gym.spaces.Box(-1.0, 1.0, (SIZE,), np.float32)
        self.action_space = gym.spaces.Box(-1.0, 1.0, (2,), np.float32)

    def reset(self, *, seed=None, options=None):
        super().reset(seed=seed)
        rng = self.np_random
        self.scenario = str(rng.choice(self.scenarios))
        obs, info = self.sim.reset(seed=int(rng.integers(2**31)), options={
            "scenario": str(PUBLIC / "scenarios" / f"{self.scenario}.json"), "flow": float(rng.uniform(*self.flow)), **(options or {}),
        })
        self.lane, self.accel = info["lane_index"], 0.0
        return obs, self._info(info)

    def step(self, action):
        obs, _, terminated, truncated, info = self.sim.step(action)
        o = decode(obs)
        asked = decode_action(action)[1]
        moved = asked != 0 and info["lane_index"] - self.lane == asked
        r = reward(o, Outcome(
            acceleration=info["acceleration"], previous_acceleration=self.accel, crashed=info["crashed"],
            infractions=sum(k != "collision" for k in info["infractions"]), missed_exit=info["rerouted"], lane_change=moved,
        ))
        self.lane, self.accel = info["lane_index"], info["acceleration"]
        return obs, r, terminated, truncated, self._info(info)

    def _info(self, info):
        infractions = [k for k in info["infractions"] if k != "collision"]
        return {**info, "infractions": infractions, "off_road": False, "missed_exit": info["rerouted"], "scenario": self.scenario}

    def close(self):
        self.sim.close()
