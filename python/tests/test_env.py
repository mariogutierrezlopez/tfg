import gymnasium as gym
import numpy as np
import pytest
from gymnasium.utils.env_checker import check_env

import tfg_sim  # noqa: F401  registra el entorno
from tfg_sim import TfgSimEnv


@pytest.mark.parametrize("observation", ["tfg", "highway"])
@pytest.mark.parametrize("action", ["continuous", "discrete"])
def test_cumple_la_interfaz_de_gymnasium(observation, action):
    env = gym.make("tfg-sim-v0", scenario="rotonda-upm", observation=observation, action=action, max_time=20)
    check_env(env.unwrapped, skip_render_check=True)
    env.close()


def test_misma_semilla_mismo_episodio():
    def run():
        env = TfgSimEnv("goya", max_time=20)
        obs, _ = env.reset(seed=7)
        out = [obs]
        for _ in range(100):
            out.append(env.step(np.array([0.3, 0.0], dtype=np.float32))[0])
        env.close()
        return np.array(out)

    np.testing.assert_array_equal(run(), run())


def test_sin_supervisor_se_salta_las_normas_y_con_el_no():
    """Un modelo que siempre acelera choca o comete infracciones; el supervisor lo evita."""
    def problems(supervised):
        found = 0
        env = TfgSimEnv("goya", vehicle="v1", supervised=supervised, max_time=90)
        for seed in range(3):
            env.reset(seed=seed)
            done = False
            while not done:
                _, _, terminated, truncated, info = env.step(np.array([1.0, 0.0], dtype=np.float32))
                found += len(info["infractions"])
                done = terminated or truncated
        env.close()
        return found

    assert problems(False) > 0
    assert problems(True) == 0


def test_errores_claros():
    with pytest.raises(FileNotFoundError):
        TfgSimEnv("no-existe")
    env = TfgSimEnv("goya", vehicle="v99")
    with pytest.raises(RuntimeError, match="v99"):
        env.reset(seed=1)
    env.close()
