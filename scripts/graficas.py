"""Dibuja las gráficas del README a partir de los resultados guardados en el repositorio.

    pip install matplotlib && python scripts/graficas.py
"""

import json
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "img"
BLUE, ORANGE, GREY, INK, SOFT = "#257de0", "#f47230", "#c9ced6", "#191919", "#666666"
plt.rcParams.update({
    "font.family": ["Helvetica Neue", "Arial", "DejaVu Sans"], "font.size": 11, "text.color": INK, "axes.labelcolor": SOFT,
    "xtick.color": SOFT, "ytick.color": SOFT, "axes.edgecolor": GREY, "axes.spines.top": False, "axes.spines.right": False,
    "axes.titlesize": 13, "axes.titleweight": "bold", "axes.titlelocation": "left", "axes.titlecolor": INK,
})
load = lambda path: json.loads((ROOT / path).read_text(encoding="utf-8"))
comma = lambda x, n=1: f"{x:.{n}f}".replace(".", ",")


def calibration() -> None:
    """Simulado frente a medido en cada sensor, con la zona donde GEH < 5."""
    fig, axes = plt.subplots(1, 2, figsize=(11, 6.4), dpi=160)
    for ax, (name, title) in zip(axes, [("goya-hora-valle", "Hora valle, 22–23 h"), ("goya-hora-punta", "Hora punta, 8–9 h")]):
        data = load(f"public/calibration/{name}.json")
        fit = next(r for r in data["results"] if r["id"] == "after")
        top = max(max(s["observed"], s["after"]) for s in data["stations"]) * 1.08
        o = np.linspace(0, top, 300)
        # GEH = 5 es 2(s − o)² = 25(s + o), una ecuación de segundo grado en s.
        root = np.sqrt(np.maximum(0, (4 * o + 25) ** 2 - 8 * (2 * o**2 - 25 * o)))
        ax.fill_between(o, np.maximum(0, (4 * o + 25 - root) / 4), (4 * o + 25 + root) / 4, color=BLUE, alpha=0.12, lw=0)
        ax.plot(o, o, color=GREY, lw=1.2, zorder=1)
        for role, color, marker, label in [("calibration", BLUE, "o", "Para calibrar"), ("validation", ORANGE, "D", "Reservado")]:
            of = [s for s in data["stations"] if s["role"] == role]
            ax.scatter([s["observed"] for s in of], [s["after"] for s in of], s=58, color=color, marker=marker, edgecolor="white", lw=1.2, zorder=3, label=label)
        ax.set(xlim=(0, top), ylim=(0, top), xlabel="Medido, veh/h", ylabel="Simulado, veh/h", aspect="equal")
        ax.set_title(title, pad=26)
        ax.text(0, 1.03, f"GEH < 5: {fit['calibration']['good']:.0%} al calibrar, {fit['validation']['good']:.0%} en los reservados".replace("%", " %"), transform=ax.transAxes, color=SOFT)
        ax.grid(color="#eef0f3", lw=0.8)
        ax.set_axisbelow(True)
    handles, labels = axes[0].get_legend_handles_labels()
    handles.append(plt.Rectangle((0, 0), 1, 1, color=BLUE, alpha=0.15, lw=0))
    fig.legend(handles, [*labels, "Zona con GEH < 5"], loc="lower center", ncol=3, frameon=False)
    fig.tight_layout(rect=(0, 0.06, 1, 0.97), w_pad=3)
    fig.savefig(OUT / "calibracion.png", facecolor="white")


def comparison() -> None:
    """Velocidad, conflictos y ayudas de cada modelo; la raya es la desviación típica."""
    names = {"normative": "Normativo", "cautious": "Prudente", "assertive": "Decidido", "calibrated": "Calibrado", "highway-env": "highway-env IDM", "agente-rl": "Agente RL"}
    rows = {(r["driver"], r["supervised"]): r["metrics"] for r in load("docs/resultados/comparacion-goya.json")["results"]}
    order = list(names)[::-1]
    panels = [("meanSpeedKmh", True, "Velocidad media", "km/h, con supervisor", 1), ("interventions", True, "Ayudas del supervisor", "en 5 minutos", 0),
              ("collisions", False, "Choques sin supervisor", "en 5 minutos", 1)]
    fig, axes = plt.subplots(1, 3, figsize=(12, 3.9), dpi=160, sharey=True)
    for ax, (key, supervised, title, unit, digits) in zip(axes, panels):
        m = [rows[d, supervised][key] for d in order]
        ax.barh(order, [x["mean"] for x in m], height=0.56, color=[ORANGE if d == "agente-rl" else BLUE for d in order])
        ax.errorbar([x["mean"] for x in m], order, xerr=[x["sd"] for x in m], fmt="none", ecolor=INK, elinewidth=1)
        top = max(x["mean"] + x["sd"] for x in m)
        for d, x in zip(order, m):
            ax.text(x["mean"] + x["sd"] + top * 0.03, d, comma(x["mean"], digits), va="center")
        ax.set_xlim(0, top * 1.2)
        ax.set_title(title, pad=22)
        ax.text(0, 1.03, unit, transform=ax.transAxes, color=SOFT)
        ax.set_xticks([])
        ax.spines[["bottom"]].set_visible(False)
        ax.tick_params(length=0)
        ax.set_yticks(order, [names[d] for d in order], color=INK)
    fig.tight_layout(w_pad=2)
    fig.savefig(OUT / "comparacion.png", facecolor="white")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    calibration()
    comparison()
