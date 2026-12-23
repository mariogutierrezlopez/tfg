"""Convierte un modelo entrenado en el par .onnx + .json que abre la aplicación.

    python export.py runs/streets/model.zip ../public/models/agente-rl
"""

from __future__ import annotations

import argparse
from pathlib import Path

import numpy as np
import onnx
from onnx.reference import ReferenceEvaluator
from stable_baselines3 import PPO

from agent.observation import SIZE
from agent.policy import export


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model")
    parser.add_argument("out", type=Path, help="ruta de salida, sin extensión")
    parser.add_argument("--name", default="Agente RL")
    parser.add_argument("--description", default="PPO entrenado en highway-env y en las calles del simulador. Ver ml/README.md.")
    args = parser.parse_args()

    model = PPO.load(args.model, device="cpu")
    export(model, args.out, args.name, args.description)
    network = onnx.load(str(args.out.with_suffix(".onnx")))
    onnx.checker.check_model(network)
    x = np.random.default_rng(0).uniform(-1, 1, (256, SIZE)).astype(np.float32)
    got = ReferenceEvaluator(network).run(None, {"observation": x})[0]
    expected = np.clip(model.predict(x, deterministic=True)[0], -1, 1)
    error = float(np.abs(got - expected).max())
    if error > 1e-4:
        raise SystemExit(f"La red exportada no coincide con la original: {error:.2e}")
    print(f"Guardado en {args.out}.onnx; diferencia máxima con PyTorch {error:.1e}")


if __name__ == "__main__":
    main()
