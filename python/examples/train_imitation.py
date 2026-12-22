"""Entrena una red pequeña que imita a un conductor sencillo y la exporta a ONNX.

Es el ejemplo completo de ida y vuelta: generar datos en el entorno, entrenar con
PyTorch y obtener los dos ficheros que se importan en la pestaña «Modelos».

    python examples/train_imitation.py --out ../public/models/red-ejemplo
"""

import argparse
import json
from pathlib import Path

import numpy as np
import torch
from torch import nn

from tfg_sim import TfgSimEnv


def teacher(obs: np.ndarray, index: dict[str, int]) -> np.ndarray:
    """Conductor de referencia: IDM hacia la velocidad aconsejada, el líder y la línea de detención."""
    value = lambda name, scale: float(obs[index[name]]) * scale  # noqa: E731
    speed, wanted = value("speed", 40), max(value("recommended_speed", 40), 0.5)
    acceleration = 1.8 * (1 - (speed / wanted) ** 4)

    def brake(gap: float, other: float) -> float:
        desired = 2.0 + max(0.0, 1.4 * speed + speed * (speed - other) / (2 * (1.8 * 2.2) ** 0.5))
        return 1.8 * (desired / max(gap, 0.3)) ** 2

    slow = 0.0
    if value("leader_gap", 100) < 99:
        slow = brake(value("leader_gap", 100), value("leader_speed", 40))
    if value("must_hold", 1) > 0.5:
        slow = max(slow, brake(value("hold_distance", 100) + 1.0, 0.0))
    acceleration = float(np.clip(acceleration - slow, -5, 3))
    lane = float(np.sign(round(value("route_shift", 4)))) if value("route_shift_distance", 300) < 200 else 0.0
    return np.array([acceleration / (3 if acceleration >= 0 else 5), lane], dtype=np.float32)


def collect(policy, scenarios, steps: int, seed: int):
    """Recorre los escenarios con `policy` y anota qué habría hecho el conductor de referencia (DAgger)."""
    xs, ys = [], []
    for k, scenario in enumerate(scenarios):
        env = TfgSimEnv(scenario, supervised=True, max_time=150)
        index = {name: i for i, name in enumerate(env.features)}
        obs, _ = env.reset(seed=seed + k)
        for _ in range(steps):
            target = teacher(obs, index)
            xs.append(obs)
            ys.append(target)
            obs, _, terminated, truncated, _ = env.step(target if policy is None else policy(obs))
            if terminated or truncated:
                obs, _ = env.reset()
        env.close()
    return np.array(xs), np.array(ys)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", default="modelo", help="ruta de salida, sin extensión")
    parser.add_argument("--steps", type=int, default=4000, help="pasos por escenario y ronda")
    parser.add_argument("--rounds", type=int, default=3)
    args = parser.parse_args()
    torch.manual_seed(0)

    scenarios = ["goya", "pozuelo", "cuzco", "rotonda-upm"]
    xs, ys = collect(None, scenarios, args.steps, seed=0)
    size = xs.shape[1]
    net = nn.Sequential(nn.Linear(size, 96), nn.Tanh(), nn.Linear(96, 96), nn.Tanh(), nn.Linear(96, 2), nn.Tanh())

    def policy(obs):
        with torch.no_grad():
            return net(torch.from_numpy(obs)[None])[0].numpy()

    for round_ in range(args.rounds):
        x, y = torch.from_numpy(xs), torch.from_numpy(ys)
        optimizer = torch.optim.Adam(net.parameters(), lr=2e-3)
        for _ in range(25):
            for batch in torch.randperm(len(x)).split(512):
                loss = nn.functional.mse_loss(net(x[batch]), y[batch])
                optimizer.zero_grad()
                loss.backward()
                optimizer.step()
        print(f"ronda {round_ + 1}: {len(x)} muestras, error {loss.item():.4f}")
        if round_ + 1 < args.rounds:
            more = collect(policy, scenarios, args.steps, seed=100 * (round_ + 1))
            xs, ys = np.concatenate([xs, more[0]]), np.concatenate([ys, more[1]])

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        net.eval(), (torch.zeros(1, size),), str(out.with_suffix(".onnx")), input_names=["observation"],
        output_names=["action"], dynamic_axes={"observation": {0: "batch"}, "action": {0: "batch"}}, dynamo=False,
    )
    manifest = {
        "format": "tfg-sim/onnx@1", "name": "Red de ejemplo",
        "description": "Perceptrón de dos capas entrenado por imitación en los cuatro escenarios.",
        "observation": "tfg-sim/obs@1", "action": "continuous", "accelerationRange": [-5, 3],
    }
    out.with_suffix(".json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Guardado en {out}.onnx y {out}.json")


if __name__ == "__main__":
    main()
