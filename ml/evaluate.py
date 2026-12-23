"""Evalúa el agente con semillas fijas, distintas de las de entrenamiento.

    python evaluate.py runs/streets/model.zip --episodes 100 --out runs/streets/evaluation.json

Se compara con un IDM que usa la misma observación. En las calles se repite con el supervisor de
seguridad, para contar cuántas veces tiene que intervenir.
"""

from __future__ import annotations

import argparse
import json
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

SEED = 1_000_000


def episodes(policy: str, kind: str, supervised: bool, seeds: list[int]) -> list[dict]:
    import torch
    torch.set_num_threads(1)
    from agent.baseline import idm_policy
    from agent.envs import make

    if policy == "idm":
        act = idm_policy
    else:
        from stable_baselines3 import PPO
        model = PPO.load(policy, device="cpu")
        act = lambda obs: model.predict(obs, deterministic=True)[0]
    env = make(kind, supervised=True) if supervised else make(kind)
    out = []
    for seed in seeds:
        obs, info = env.reset(seed=seed)
        e = {"seed": seed, "scenario": info.get("scenario"), "reward": 0.0, "steps": 0, "distance": 0.0, "infractions": [], "missed_exits": 0, "rescues": 0, "rescued_steps": 0, "hard_braking": 0}
        helped = False
        while True:
            obs, r, terminated, truncated, info = env.step(act(obs))
            e["reward"] += r
            e["steps"] += 1
            e["distance"] += info["speed"] * 0.1
            e["infractions"] += info["infractions"]
            e["missed_exits"] += bool(info["missed_exit"])
            e["hard_braking"] += info["acceleration"] < -4
            # Una ayuda es cada vez que el supervisor empieza a corregir, no cada décima que dura.
            e["rescues"] += bool(info["intervened"]) and not helped
            e["rescued_steps"] += bool(info["intervened"])
            helped = bool(info["intervened"])
            if terminated or truncated:
                e.update(crashed=bool(info["crashed"] or info["off_road"]), arrived=bool(info["arrived"]))
                break
        out.append(e)
    env.close()
    return out


def summary(runs: list[dict]) -> dict:
    n = len(runs)
    km = sum(r["distance"] for r in runs) / 1000
    seconds = sum(r["steps"] for r in runs) / 10
    kinds: dict[str, int] = {}
    for r in runs:
        for k in r["infractions"]:
            kinds[k] = kinds.get(k, 0) + 1
    p = sum(r["crashed"] for r in runs) / n
    return {
        "episodes": n, "km": round(km, 1), "collision_rate": round(p, 4), "collision_rate_se": round(float(np.sqrt(p * (1 - p) / n)), 4),
        "arrived_rate": round(sum(r["arrived"] for r in runs) / n, 3), "mean_speed_kmh": round(km / seconds * 3600, 1),
        "mean_reward": round(float(np.mean([r["reward"] for r in runs])), 2), "sd_reward": round(float(np.std([r["reward"] for r in runs], ddof=1)), 2) if n > 1 else None,
        "infractions": kinds, "infractions_per_km": round(sum(kinds.values()) / max(km, 1e-9), 3), "missed_exits": sum(r["missed_exits"] for r in runs),
        "rescues": sum(r["rescues"] for r in runs), "rescues_per_km": round(sum(r["rescues"] for r in runs) / max(km, 1e-9), 2),
        "rescued_time": round(sum(r["rescued_steps"] for r in runs) / max(1, sum(r["steps"] for r in runs)), 4),
        "hard_braking_per_km": round(sum(r["hard_braking"] for r in runs) / max(km, 1e-9), 2),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model")
    parser.add_argument("--episodes", type=int, default=100)
    parser.add_argument("--env", choices=["avenue", "streets"], nargs="*", default=["avenue", "streets"])
    parser.add_argument("--jobs", type=int, default=6)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()

    cases = [(kind, p, s) for kind in args.env for p in (args.model, "idm") for s in ((False, True) if kind == "streets" else (False,))]
    seeds = [SEED + i for i in range(args.episodes)]
    results = []
    with ProcessPoolExecutor(args.jobs) as pool:
        pending = [(c, [pool.submit(episodes, c[1], c[0], c[2], seeds[k::args.jobs]) for k in range(min(args.jobs, len(seeds)))]) for c in cases]
        for (kind, policy, supervised), parts in pending:
            runs = sorted((e for part in parts for e in part.result()), key=lambda e: e["seed"])
            row = {"env": kind, "policy": "idm" if policy == "idm" else "agent", "supervised": supervised, **summary(runs)}
            zones = sorted({r["scenario"] for r in runs if r["scenario"]})
            if zones:
                # La media esconde diferencias grandes: Goya está llena de semáforos y la glorieta no tiene.
                row["by_scenario"] = {z: summary([r for r in runs if r["scenario"] == z]) for z in zones}
            results.append(row)
            print(json.dumps(row, ensure_ascii=False), flush=True)
    if args.out:
        args.out.write_text(json.dumps({"first_seed": SEED, "episodes": args.episodes, "results": results}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
