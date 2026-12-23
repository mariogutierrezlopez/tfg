# Agente RL

Entrena con aprendizaje por refuerzo el conductor «Agente RL» de la aplicación. Es un proyecto aparte: la web solo usa el fichero ONNX que sale de aquí.

## Preparación

Python 3.15 y Node.js 20 o posterior. Desde la raíz del repositorio:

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

# 2. Avenidas sintéticas en highway-env
python train.py --env avenue --out runs/avenue

# 3. Calles reales, partiendo de lo anterior
python train.py --env streets --init runs/avenue/model.zip --lr 1e-4 --out runs/streets

# 4. Evaluar y publicar en la aplicación
python evaluate.py runs/streets/model.zip --out runs/streets/evaluation.json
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
