# Agente RL

Entrena con aprendizaje por refuerzo el conductor «Agente RL» de la aplicación. Es un proyecto aparte: la web solo usa el fichero ONNX que sale de aquí.

## Preparación

Python 3.15 y Node.js 22 o posterior. Desde la raíz del repositorio:

```bash
npm install && npm run build:headless
cd ml
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
```

## Reentrenar

```bash
# 1. Comprobar en unos minutos que todo el circuito funciona
python train.py --env avenue --steps 50000 --out runs/prueba
python export.py runs/prueba/model.zip runs/prueba/agente

# 2. Avenidas sintéticas en highway-env (4,5 millones de decisiones en dos tandas, unos 40 min)
python train.py --env avenue --steps 3000000 --out runs/avenue
python train.py --env avenue --steps 1500000 --init runs/avenue/model.zip --lr 2e-4 --out runs/avenue2

# 3. Calles reales, partiendo de lo anterior (unos 27 min)
python train.py --env streets --steps 4000000 --init runs/avenue2/model.zip --lr 2e-4 --out runs/streets

# 4. Evaluar y publicar en la aplicación
python evaluate.py runs/streets/model.zip --out results/evaluation.json
python export.py runs/streets/model.zip ../public/models/agente-rl
```

Cada entrenamiento guarda `model.zip`, `config.json`, `curves.csv` y `curves.png`. Pruebas: `pytest`.

## Qué ve y qué decide

- **Observación**: el vector [`tfg-sim/obs@1`](../docs/formatos.md) de 32 variables, el mismo que recibe en el navegador. `tests/test_agent.py` y `tests/observation.test.ts` leen un mismo fichero y fallan si las dos codificaciones se separan.
- **Acción**, cada 0,1 s: aceleración (de -5 a 3 m/s²) y cambio de carril (se pide por encima de 0,5 o por debajo de -0,5). El volante lo lleva el control lateral, igual que con los demás modelos.

## Entornos

| Entorno | Para qué | Qué es |
|---|---|---|
| `avenue` | Aprender lo básico, rápido | Calles de [highway-env](https://github.com/Farama-Foundation/HighwayEnv) con carriles, límites, densidad, semáforos, stops, cedas, curvas y desvíos al azar |
| `streets` | Afinar y evaluar | El núcleo del simulador en Goya, Cuzco, Pozuelo y la glorieta de la UPM |

highway-env no trae semáforos ni prioridades: los añade `agent/avenue.py` sobre su carretera y sus vehículos IDM.

## Recompensa

La tabla completa, con el motivo de cada término, está en [`agent/reward.py`](agent/reward.py). Premia avanzar a la velocidad aconsejada y castiga chocar o salirse, las infracciones, frenar fuerte y cambiar de carril sin que la ruta lo pida.

La primera tanda en avenidas usó la recompensa anterior (perder un desvío costaba 3 y no había aviso previo). Con la actual, el resultado no será idéntico.

## Resultados

100 episodios de hasta 2 minutos con semillas fijas (1.000.000 a 1.000.099) que no se usaron para entrenar. El modelo se eligió con otras, aunque el último ajuste de la recompensa se decidió viendo los fallos de la versión anterior en 60 de estas. La referencia es un IDM que ve exactamente la misma observación. Datos en [`results/evaluation.json`](results/evaluation.json).

**En las calles del simulador**

| | Agente | Agente con supervisor | IDM | IDM con supervisor |
|---|---|---|---|---|
| Episodios con choque | 3 % | 0 % | 0 % | 0 % |
| Velocidad media | 26,5 km/h | 25,8 km/h | 27,1 km/h | 27,1 km/h |
| Recompensa media (desv. típica) | 68,3 (33,4) | 74,7 (27,4) | 84,3 (25,1) | 84,2 (25,1) |
| Semáforos en rojo | 20 | 0 | 0 | 0 |
| Desvíos perdidos | 19 | 17 | 4 | 4 |
| Frenadas bruscas por km | 0,61 | 0,44 | 0,96 | 0,92 |
| Ayudas del supervisor por km | – | 1,35 | – | 0,06 |

La media esconde diferencias grandes entre zonas. Esto es el agente:

| Zona | Km sin supervisor | Rojos por km sin supervisor | Episodios con choque sin supervisor | Ayudas por km con supervisor |
|---|---|---|---|---|
| Goya | 13,6 | 1,03 | 10 % de 20 | 2,35 |
| Castellana y Cuzco | 16,0 | 0,38 | 0 % de 22 | 1,14 |
| Pozuelo | 19,8 | 0,00 | 4 % de 27 | 1,85 |
| Glorieta de la UPM | 27,4 | 0,00 | 0 % de 31 | 0,62 |

**En las avenidas de highway-env** el agente final choca en el 34 % de los episodios; el IDM, en ninguno. Al afinarlo en las calles olvidó parte de lo aprendido antes. No conviene usarlo fuera del simulador.

![Entrenamiento en las calles](results/curvas-calles.png)

- El agente **no supera al IDM**. Conduce a una velocidad parecida y frena con más suavidad, pero sin supervisor choca alguna vez, se salta semáforos y pierde más desvíos.
- Con el supervisor no hubo choques ni infracciones en 100 episodios. A cambio, le ayuda más de una vez por kilómetro.
- La curva se estanca a partir del primer millón de decisiones: entrenar más con esta receta no lo arregla. Lo siguiente sería seguir mezclando avenidas durante el afinado, dar memoria a la red o castigar los semáforos con más peso.
- Se probaron dos versiones. La anterior se saltaba menos semáforos, pero frenaba de golpe 13 veces más y chocaba en el 10 % de otros 100 episodios, frente al 6 % de esta.
