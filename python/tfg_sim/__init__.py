"""Entorno Gymnasium que ejecuta el mismo núcleo que la aplicación web."""

from gymnasium.envs.registration import register

from .env import TfgSimEnv

register(id="tfg-sim-v0", entry_point="tfg_sim.env:TfgSimEnv")

__all__ = ["TfgSimEnv"]
