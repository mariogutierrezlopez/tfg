from __future__ import annotations

import base64
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import gymnasium as gym
import numpy as np

CORE = Path(__file__).with_name("core.mjs")
#: Escenarios de la aplicación, cuando se trabaja desde el repositorio.
PUBLIC = Path(__file__).resolve().parents[2] / "public"

#: Acciones discretas de highway-env, en su mismo orden.
LANE_LEFT, IDLE, LANE_RIGHT, FASTER, SLOWER = range(5)
ACCELERATION = (-5.0, 3.0)


class TfgSimEnv(gym.Env):
    """Conduce un vehículo por calles reales, con el resto del tráfico simulado.

    Args:
        scenario: nombre de un escenario incluido ("goya", "pozuelo"...) o ruta a un JSON.
        observation: "tfg" (vector tfg-sim/obs@1) o "highway" (Kinematics 5x5 de highway-env).
        action: "continuous" ([aceleración, carril] en [-1, 1]) o "discrete" (DiscreteMetaAction).
        vehicle: id del vehículo del escenario; si falta, cada episodio sortea una ruta.
        supervised: si es True, el supervisor corrige las acciones peligrosas.
        max_time: segundos simulados antes de truncar el episodio.
    """

    metadata = {"render_modes": []}

    def __init__(
        self,
        scenario: str = "goya",
        observation: str = "tfg",
        action: str = "continuous",
        vehicle: str | None = None,
        flow: float | None = None,
        weather: str | None = None,
        supervised: bool = False,
        max_time: float = 240.0,
        node: str = "node",
    ):
        if observation not in ("tfg", "highway"):
            raise ValueError("observation debe ser 'tfg' o 'highway'")
        if action not in ("continuous", "discrete"):
            raise ValueError("action debe ser 'continuous' o 'discrete'")
        path = Path(scenario) if scenario.endswith(".json") else PUBLIC / "scenarios" / f"{scenario}.json"
        if not path.exists():
            raise FileNotFoundError(f"No existe el escenario {path}")
        if not CORE.exists():
            raise FileNotFoundError("Falta core.mjs: ejecuta «npm run build:headless» en la raíz del proyecto.")
        if not shutil.which(node):
            raise FileNotFoundError("Hace falta Node.js 20 o superior para ejecutar el simulador.")
        self._options: dict[str, Any] = {
            "scenario": str(path.resolve()), "root": str(PUBLIC), "observation": observation, "supervised": supervised,
            **{k: v for k, v in {"vehicle": vehicle, "flow": flow, "weather": weather}.items() if v is not None},
        }
        self._discrete = action == "discrete"
        self._max_time = max_time
        self._node = node
        self._process: subprocess.Popen[str] | None = None
        self._start = 0.0
        self._target = 0.0

        if observation == "tfg":
            self.features = [f["name"] for f in self._call({"cmd": "describe"})["features"]]
            self._shape: tuple[int, ...] = (len(self.features),)
        else:
            self._shape = (5, 5)
        self.observation_space = gym.spaces.Box(-1.0, 1.0, self._shape, np.float32)
        self.action_space = gym.spaces.Discrete(5) if self._discrete else gym.spaces.Box(-1.0, 1.0, (2,), np.float32)

    def reset(self, *, seed: int | None = None, options: dict | None = None):
        super().reset(seed=seed)
        episode = int(self.np_random.integers(1, 2**31 - 1))
        state = self._call({"cmd": "reset", "options": {**self._options, "seed": episode, **(options or {})}})
        info = state["info"]
        self._start = info["time"]
        self._target = info["speed"]
        return self._observation(state), info

    def step(self, action):
        state = self._discrete_step(int(action)) if self._discrete else self._continuous_step(action)
        info = state["info"]
        truncated = not state["terminated"] and info["time"] - self._start >= self._max_time
        return self._observation(state), self.reward(info), state["terminated"], truncated, info

    def sensors(self, camera: dict | None = None, lidar: dict | None = None) -> dict:
        """Cajas 2D y lidar del vehículo en este instante. No cambia la simulación.

        Solo hay que indicar lo que se quiera distinto de lo normal, por ejemplo
        ``env.sensors(camera={"fov": 70}, lidar={"channels": 64, "mount": {"z": 2}})``.
        Los nombres son los de `src/core/sensors/config.ts`. Las imágenes necesitan
        una tarjeta gráfica y solo se exportan desde la web.
        """
        reply = self._call({"cmd": "sensors", "config": {"camera": camera or {}, "lidar": lidar or {}}})
        scan = reply["lidar"]
        scan["points"] = np.frombuffer(base64.b64decode(scan["points"]), "<f4").reshape(-1, 3)
        scan["labels"] = np.frombuffer(base64.b64decode(scan["labels"]), np.uint8)
        scan["lidar_to_world"] = np.array(scan["lidar_to_world"])
        for key in ("intrinsics", "world_to_camera"):
            reply["camera"][key] = np.array(reply["camera"][key])
        return reply

    def reward(self, info: dict) -> float:
        """Avanzar a la velocidad aconsejada, sin infracciones ni choques. Se puede redefinir."""
        wanted = max(info["recommended_speed"], 1.0)
        # Esperar en un semáforo o un ceda no es perder el tiempo.
        waiting = info["hold_distance"] is not None and info["hold_distance"] < 3 and info["speed"] < 1
        progress = 1.0 if waiting else 1.0 - min(abs(info["speed"] - wanted) / wanted, 1.0)
        reward = 0.1 * progress - 0.002 * info["acceleration"] ** 2
        reward -= 5.0 * sum(kind != "collision" for kind in info["infractions"])
        if info["crashed"]:
            reward -= 20.0
        if info["arrived"]:
            reward += 10.0
        return float(reward)

    def close(self):
        if self._process:
            self._process.stdin.close()
            self._process.stdout.close()
            self._process.wait(timeout=5)
            self._process = None

    def _continuous_step(self, action):
        a, lane = np.clip(np.asarray(action, dtype=np.float64).reshape(-1), -1, 1)
        acceleration = a * ACCELERATION[1] if a >= 0 else -a * ACCELERATION[0]
        change = 1 if lane > 0.5 else -1 if lane < -0.5 else 0
        return self._call({"cmd": "step", "action": {"acceleration": acceleration, "laneChange": change}})

    def _discrete_step(self, action: int):
        """Un segundo por acción, como highway-env: la velocidad objetivo cambia en escalones."""
        if action == FASTER:
            self._target = min(self._target + 2.5, 40.0)
        elif action == SLOWER:
            self._target = max(self._target - 2.5, 0.0)
        change = {LANE_LEFT: 1, LANE_RIGHT: -1}.get(action, 0)
        kinds: list[str] = []
        state: dict = {}
        for i in range(10):
            speed, limit = (self._last["speed"], self._last["recommended_speed"])
            acceleration = float(np.clip((min(self._target, limit) - speed) / 0.6, *ACCELERATION))
            state = self._call(
                {"cmd": "step", "action": {"acceleration": acceleration, "laneChange": change if i == 0 else 0}}
            )
            kinds += state["info"]["infractions"]
            if state["terminated"]:
                break
        state["info"]["infractions"] = kinds
        return state

    def _observation(self, state: dict) -> np.ndarray:
        return np.asarray(state["observation"], dtype=np.float32).reshape(self._shape)

    def _call(self, request: dict) -> dict:
        if self._process is None:
            self._process = subprocess.Popen(
                [self._node, str(CORE)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8"
            )
        self._process.stdin.write(json.dumps(request) + "\n")
        self._process.stdin.flush()
        line = self._process.stdout.readline()
        if not line:
            raise RuntimeError("El simulador se ha cerrado de forma inesperada.")
        reply = json.loads(line)
        if "error" in reply:
            raise RuntimeError(reply["error"])
        if "info" in reply:
            self._last = reply["info"]
        return reply
