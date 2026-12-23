"""Genera el fichero con el que la prueba de TypeScript comprueba que codifica igual que Python.

    python tests/make_fixture.py
"""

import json
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from agent.observation import FEATURES, encode  # noqa: E402

OUT = Path(__file__).resolve().parents[2] / "tests/fixtures/observation-v1.json"


def main():
    rng = np.random.default_rng(0)
    # Hasta un 30 % por encima de la escala, para comprobar también el recorte.
    samples = [{name: float(rng.uniform(-1.3, 1.3) * scale) for name, scale in FEATURES} for _ in range(20)]
    OUT.write_text(json.dumps({
        "features": FEATURES, "samples": [{"physical": s, "vector": encode(s).tolist()} for s in samples],
    }) + "\n")


if __name__ == "__main__":
    main()
