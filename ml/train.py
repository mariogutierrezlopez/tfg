"""Entrena el agente con PPO y guarda el modelo y sus curvas.

    python train.py --env avenue --steps 2000000 --out runs/avenue
    python train.py --env streets --steps 1000000 --init runs/avenue/model.zip --out runs/streets
"""

from __future__ import annotations

import argparse
import csv
import json
import time
from collections import deque
from functools import partial
from pathlib import Path

import numpy as np
import torch
from stable_baselines3 import PPO
from stable_baselines3.common.callbacks import BaseCallback
from stable_baselines3.common.monitor import Monitor
from stable_baselines3.common.vec_env import SubprocVecEnv

from agent.envs import make
from agent.policy import new_model

COLUMNS = ["steps", "minutes", "episodes", "reward", "crash_rate", "infractions", "missed_exits", "arrived_rate", "mean_speed", "episode_seconds"]


class Curves(BaseCallback):
    """Una fila por actualización, con la media de los últimos 200 episodios."""

    def __init__(self, path: Path):
        super().__init__()
        self.path, self.start, self.count = path, time.time(), 0
        self.recent: deque[dict] = deque(maxlen=200)

    def _on_training_start(self) -> None:
        self.live = [self._blank() for _ in range(self.training_env.num_envs)]
        self.file = self.path.open("w", newline="", encoding="utf-8")
        self.writer = csv.DictWriter(self.file, COLUMNS)
        self.writer.writeheader()

    @staticmethod
    def _blank() -> dict:
        return {"reward": 0.0, "infractions": 0, "missed": 0, "speed": 0.0, "steps": 0}

    def _on_step(self) -> bool:
        for i, info in enumerate(self.locals["infos"]):
            e = self.live[i]
            e["reward"] += float(self.locals["rewards"][i])
            e["infractions"] += len(info["infractions"])
            e["missed"] += bool(info["missed_exit"])
            e["speed"] += info["speed"]
            e["steps"] += 1
            if self.locals["dones"][i]:
                self.recent.append({**e, "crash": info["crashed"] or info["off_road"], "arrived": info["arrived"]})
                self.live[i] = self._blank()
                self.count += 1
        return True

    def _on_rollout_end(self) -> None:
        if not self.recent:
            return
        mean = lambda key: float(np.mean([e[key] for e in self.recent]))
        steps = sum(e["steps"] for e in self.recent)
        row = {
            "steps": self.num_timesteps, "minutes": round((time.time() - self.start) / 60, 2), "episodes": self.count,
            "reward": round(mean("reward"), 2), "crash_rate": round(mean("crash"), 4), "infractions": round(mean("infractions"), 3),
            "missed_exits": round(mean("missed"), 3), "arrived_rate": round(mean("arrived"), 3),
            "mean_speed": round(sum(e["speed"] for e in self.recent) / steps, 2), "episode_seconds": round(steps / len(self.recent) / 10, 1),
        }
        self.writer.writerow(row)
        self.file.flush()
        print(" ".join(f"{k}={v}" for k, v in row.items()), flush=True)

    def _on_training_end(self) -> None:
        self.file.close()


def plot(path: Path, out: Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    with path.open(encoding="utf-8") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        return
    x = [int(r["steps"]) / 1e6 for r in rows]
    panels = [("reward", "Recompensa por episodio", 1), ("crash_rate", "Episodios con choque, %", 100), ("infractions", "Infracciones por episodio", 1), ("mean_speed", "Velocidad media, km/h", 3.6)]
    fig, axes = plt.subplots(1, 4, figsize=(14, 3), constrained_layout=True)
    for ax, (key, title, k) in zip(axes, panels):
        ax.plot(x, [float(r[key]) * k for r in rows], color="#1457a8", linewidth=2)
        ax.set_title(title, fontsize=10, loc="left")
        ax.set_xlabel("Millones de decisiones", fontsize=9)
        ax.grid(color="#e2e6eb", linewidth=0.8)
        ax.spines[["top", "right"]].set_visible(False)
        ax.tick_params(labelsize=8)
    fig.savefig(out, dpi=140)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--env", choices=["avenue", "streets"], default="avenue")
    parser.add_argument("--steps", type=int, default=2_000_000)
    parser.add_argument("--envs", type=int, default=8, help="entornos en paralelo, uno por proceso")
    parser.add_argument("--init", type=Path, help="modelo del que partir")
    parser.add_argument("--lr", type=float, default=3e-4)
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()

    torch.set_num_threads(2)
    args.out.mkdir(parents=True, exist_ok=True)
    env = SubprocVecEnv([partial(make_monitored, args.env) for _ in range(args.envs)], start_method="spawn")
    env.seed(args.seed)
    schedule = lambda left: args.lr * max(left, 0.1)
    if args.init:
        model = PPO.load(args.init, env=env, device="cpu", custom_objects={"learning_rate": schedule, "lr_schedule": schedule}, seed=args.seed)
    else:
        model = new_model(env, args.seed, learning_rate=schedule)
    (args.out / "config.json").write_text(json.dumps({k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()}, indent=2) + "\n")
    try:
        model.learn(args.steps, callback=Curves(args.out / "curves.csv"), reset_num_timesteps=True)
    finally:
        model.save(args.out / "model.zip")
        env.close()
    plot(args.out / "curves.csv", args.out / "curves.png")
    print(f"Guardado en {args.out}")


def make_monitored(kind: str):
    return Monitor(make(kind))


if __name__ == "__main__":
    main()
