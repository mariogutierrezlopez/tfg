"""Red del agente y su exportación a ONNX."""

from __future__ import annotations

import json
from pathlib import Path

import torch
from stable_baselines3 import PPO
from stable_baselines3.common.torch_layers import BaseFeaturesExtractor
from torch import nn

from .action import ACCELERATION
from .observation import INDEX, SIZE

#: Distancias en las que un metro importa mucho cerca y nada lejos.
NEAR = ["leader_gap", "left_front_gap", "left_rear_gap", "right_front_gap", "right_rear_gap", "junction_distance", "hold_distance", "route_shift_distance"]
LAYERS = [128, 128]


class Magnified(BaseFeaturesExtractor):
    """Añade ``exp(-d / 10 m)`` de cada distancia. En el vector, parar a 1 m o a 3 m de la línea son 0,01 y 0,03."""

    def __init__(self, space):
        super().__init__(space, SIZE + len(NEAR))
        self.register_buffer("near", torch.tensor([INDEX[n] for n in NEAR]))
        self.register_buffer("rate", torch.tensor([30.0 if n == "route_shift_distance" else 10.0 for n in NEAR]))

    def forward(self, x):
        return torch.cat([x, torch.exp(-x[:, self.near] * self.rate)], dim=1)


def new_model(env, seed: int, **kwargs) -> PPO:
    """PPO y no DQN: la aceleración es continua, y PPO es estable sin ajustar mucho."""
    options = dict(
        learning_rate=3e-4, n_steps=1024, batch_size=1024, n_epochs=8, gamma=0.99, gae_lambda=0.95, clip_range=0.2,
        ent_coef=0.0, vf_coef=0.5, max_grad_norm=0.5, target_kl=0.03,
    )
    model = PPO("MlpPolicy", env, seed=seed, device="cpu", policy_kwargs=dict(
        net_arch=LAYERS, activation_fn=nn.Tanh, features_extractor_class=Magnified,
    ), **{**options, **kwargs})
    with torch.no_grad():
        # A 10 decisiones por segundo, explorar el carril con el mismo ruido que la aceleración sería
        # cambiar de carril sin parar. El sesgo compensa que frenar (-5) pese más que acelerar (+3).
        model.policy.log_std.copy_(torch.log(torch.tensor([0.45, 0.2])))
        model.policy.action_net.bias.copy_(torch.tensor([0.2, 0.0]))
    return model


class Actor(nn.Module):
    """Solo lo que hace falta para conducir: la acción media, sin la parte que estima el valor."""

    def __init__(self, model: PPO):
        super().__init__()
        p = model.policy
        self.features, self.body, self.head = p.pi_features_extractor, p.mlp_extractor.policy_net, p.action_net

    def forward(self, observation):
        return torch.clamp(self.head(self.body(self.features(observation))), -1.0, 1.0)


def export(model: PPO, out: Path, name: str, description: str) -> None:
    actor = Actor(model).eval()
    out.parent.mkdir(parents=True, exist_ok=True)
    torch.onnx.export(
        actor, (torch.zeros(1, SIZE),), str(out.with_suffix(".onnx")), input_names=["observation"], output_names=["action"],
        dynamic_axes={"observation": {0: "batch"}, "action": {0: "batch"}}, dynamo=False,
    )
    manifest = {
        "format": "tfg-sim/onnx@1", "name": name, "description": description,
        "observation": "tfg-sim/obs@1", "action": "continuous", "accelerationRange": list(ACCELERATION),
    }
    out.with_suffix(".json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
