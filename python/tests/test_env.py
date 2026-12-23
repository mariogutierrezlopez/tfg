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


def test_medir_no_cambia_la_simulacion():
    def drive(look: bool):
        env = TfgSimEnv("goya")
        env.reset(seed=3)
        out = []
        for i in range(60):
            observation, *_ = env.step([0.4, 0.0])
            out.append(observation)
            if look and i % 10 == 0:
                env.sensors()
        env.close()
        return np.array(out)

    assert np.array_equal(drive(False), drive(True))


def test_el_lidar_y_la_camara_coinciden():
    env = TfgSimEnv("goya")
    env.reset(seed=3)
    for _ in range(30):
        env.step([0.4, 0.0])
    scan = env.sensors(lidar={"noise": 0, "channels": 16})
    with pytest.raises(RuntimeError, match="camera.fov"):
        env.sensors(camera={"fov": 500})
    env.close()
    points, labels = scan["lidar"]["points"], scan["lidar"]["labels"]
    assert len(points) == len(labels) > 1000
    world = np.c_[points, np.ones(len(points))] @ scan["lidar"]["lidar_to_world"].T
    # Los puntos del suelo están a la altura cero del mundo.
    assert np.abs(world[labels == 0, 2]).max() < 1e-3
    # Y proyectados quedan por debajo del horizonte de una cámara sin inclinar.
    camera = world[labels == 0] @ scan["camera"]["world_to_camera"].T
    ahead = camera[camera[:, 2] > 1]
    v = (ahead @ np.c_[scan["camera"]["intrinsics"], np.zeros(3)].T)[:, 1] / ahead[:, 2]
    assert (v > scan["camera"]["height"] / 2).all()
