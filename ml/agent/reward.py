"""Recompensa por decisión (cada 0,1 s). Es la misma en los dos entornos.

======================  =========================  ====================================================
Término                 Valor                      Por qué
======================  =========================  ====================================================
Avance                  +0,1 · v / v aconsejada    Llegar antes; por encima de la aconsejada, resta
Espera justificada      +0,1                       Parar en rojo no debe costar más que saltárselo
Frenada necesaria       -0,05 por m/s² sobre 2,5   Avisa del peligro antes de que sea un choque
Frenada fuerte          -0,06 · (exceso de 3)²     Comodidad y seguridad de quien va detrás
Brusquedad              -0,02 · |Δa|               Evita acelerar y frenar a tirones
Cambio innecesario      -0,3                       Solo si la ruta no lo pide
Carril equivocado       hasta -0,08                Crece en los 100 m antes del desvío: avisa a tiempo
Desvío perdido          -10                        Llegar al desvío en el carril equivocado
Infracción              -10                        Semáforo, stop o prioridad
Choque o salirse        -30 y fin del episodio     Lo peor que puede pasar
======================  =========================  ====================================================

La espera vale lo mismo que avanzar a propósito. Si valiera cero, con un factor de descuento de 0,99
saltarse un rojo de 60 s (-10) saldría casi tan rentable como esperar.

En la primera versión, perder un desvío costaba 3 y no había aviso previo: el agente perdía 14 en 45 km,
frente a 3 del IDM. Con el descuento, un castigo a 10 s vista pesa poco más de un tercio.
"""

from __future__ import annotations

from dataclasses import dataclass

PROGRESS = 0.1
CRASH = -30.0
INFRACTION = -10.0
MISSED = -10.0
WRONG_LANE = -0.08
LANE_CHANGE = -0.3


@dataclass
class Outcome:
    """Lo que ha pasado durante una decisión."""

    acceleration: float
    previous_acceleration: float
    crashed: bool = False
    infractions: int = 0
    missed_exit: bool = False
    lane_change: bool = False


def required_braking(o: dict[str, float]) -> float:
    """Deceleración constante que hace falta para no pasarse de la línea ni chocar con el de delante, m/s²."""
    need = 0.0
    if o["must_hold"] > 0.5:
        need = o["speed"] ** 2 / (2 * max(o["hold_distance"], 0.5))
    closing = max(o["speed"] - o["leader_speed"], 0.0)
    if o["leader_gap"] < 99:
        need = max(need, closing**2 / (2 * max(o["leader_gap"] - 1.0, 0.3)))
    return need


def waiting(o: dict[str, float]) -> bool:
    """Parado donde toca: ante la línea o detrás de alguien parado."""
    if o["speed"] > 1:
        return False
    at_line = o["must_hold"] > 0.5 and o["hold_distance"] < 4
    return at_line or (o["leader_gap"] < 5 and o["leader_speed"] < 1.5)


def reward(o: dict[str, float], x: Outcome) -> float:
    """``o`` es la observación física (:func:`agent.observation.decode`) tras la decisión."""
    if x.crashed:
        return CRASH
    wanted = max(o["recommended_speed"], 1.0)
    ratio = o["speed"] / wanted
    r = PROGRESS if waiting(o) else PROGRESS * (ratio if ratio <= 1 else 1 - 4 * (ratio - 1))
    r -= 0.05 * min(max(required_braking(o) - 2.5, 0.0), 6.0)
    r -= 0.06 * max(-x.acceleration - 3.0, 0.0) ** 2
    r -= 0.02 * min(abs(x.acceleration - x.previous_acceleration), 4.0)
    if x.lane_change and round(o["route_shift"]) == 0:
        r += LANE_CHANGE
    if round(o["route_shift"]) != 0:
        r += WRONG_LANE * max(1.0 - o["route_shift_distance"] / 100, 0.0)
    if x.missed_exit:
        r += MISSED
    return r + INFRACTION * x.infractions
