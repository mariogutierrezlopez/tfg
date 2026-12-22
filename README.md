# Simulador de conducción autónoma

Trabajo de Fin de Grado. Simula vehículos con física realista sobre calles reales de OpenStreetMap, con varios carriles, semáforos, stops, cedas y glorietas, y sirve para probar y comparar modelos de conducción propios.

No necesita claves ni cuentas: el mapa, las calles y el buscador son servicios libres basados en OpenStreetMap.

## Empezar

Requiere Node.js 22 o superior.

```bash
npm install
npm run dev
```

| Orden | Para qué |
|---|---|
| `npm test` | Pruebas del núcleo |
| `npm run lint` | Revisión de estilo |
| `npm run build` | Versión de producción en `dist/` |
| `npm run build:headless` | Núcleo sin interfaz para Python |
| `npm run scenario:fetch -- nombre sur,oeste,norte,este` | Descarga una zona a `public/networks/` |

## Qué se puede hacer

- **Simular cualquier zona**: busca un lugar y pulsa «Simular esta zona». Se guarda 30 días en el navegador.
- **Añadir vehículos**: marca salida y llegada en el mapa y elige modelo, tipo de vehículo y hora de salida.
- **Cambiar señales**: haz clic al final de una calle para poner semáforo, stop o ceda, y ajustar los tiempos.
- **Importar modelos**: árboles de decisión JSON y redes neuronales ONNX. Ver [docs/formatos.md](docs/formatos.md).
- **Comparar modelos**: repite el mismo viaje con cada uno y puntúa seguridad, normas, suavidad y tiempo.
- **Guardar y exportar**: escenarios JSON, telemetría a 10 Hz y resultados en CSV. También abre los CSV de la versión anterior.

Atajos: espacio reproduce o pausa, punto avanza una décima, Esc cancela.

## Modelos incluidos

| Modelo | Descripción |
|---|---|
| Normativo, Prudente, Decidido | IDM para la distancia y MOBIL para los carriles, con las normas de prioridad |
| highway-env IDM | Réplica del `IDMVehicle` de [highway-env](https://github.com/Farama-Foundation/HighwayEnv), contrastada con la librería original |

El **supervisor de seguridad** corrige al modelo si va a chocar o a saltarse una señal, y cuenta cuántas veces lo hace. Se puede quitar en cada vehículo.

## Entrenar modelos en Python

`python/` es un entorno [Gymnasium](https://gymnasium.farama.org/) que ejecuta el mismo núcleo que la web.

```bash
npm run build:headless
pip install -e "python[train]"
python python/examples/train_imitation.py --out mi-modelo
```

El ejemplo genera `mi-modelo.onnx` y `mi-modelo.json`, listos para importar en la pestaña «Modelos».

```python
import gymnasium as gym
import tfg_sim

env = gym.make("tfg-sim-v0", scenario="goya", observation="tfg", action="continuous")
obs, info = env.reset(seed=0)
```

Con `observation="highway"` y `action="discrete"` usa la misma observación y acciones que highway-env.

## Estructura

```
src/core/     Núcleo en TypeScript puro, sin React ni navegador
  geometry/     Líneas, proyección y ángulos
  network/      De OpenStreetMap a carriles, prioridades, semáforos y rutas
  vehicle/      Tipos de vehículo y dinámica
  drivers/      Modelos de conducción y sus formatos
  simulation/   Percepción, supervisor, métricas y bucle de simulación
  scenario/     Lectura y validación de escenarios
  analysis/     Telemetría y comparación
src/data/     Descargas, caché local e importación de ficheros
src/state/    Estado de la aplicación y reloj
src/map/      Mapa, calzadas y dibujo de vehículos
src/ui/       Paneles
headless/     Núcleo por línea de órdenes, para Python
python/       Entorno Gymnasium y ejemplo de entrenamiento
tests/        Pruebas del núcleo
examples/     Árboles y escenario de la primera versión
```

## Física

Modelo bicicleta dinámico a 50 Hz con deriva de neumáticos, elipse de adherencia, potencia, resistencia aerodinámica y retardo de motor y frenos. Los modelos deciden a 10 Hz. Con la misma semilla, la simulación se repite exactamente.

## Límites conocidos

- Solo circulación por la derecha, y sin peatones ni ciclistas.
- Los tiempos de los semáforos son estimados: OpenStreetMap no los publica.
- Donde OpenStreetMap no indica la prioridad, se deduce de la importancia de las calles.
- Con tráfico muy denso puede aparecer algún bloqueo, que se resuelve retirando un vehículo y queda en el registro, o un choque aislado.
- La nota de 0 a 100 es una escala propia para comparar modelos, no una medida homologada.

## Datos

Calles y mapa © colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL). Teselas de [OpenFreeMap](https://openfreemap.org), buscador [Photon](https://photon.komoot.io) y descargas por [Overpass](https://overpass-api.de). Son servicios públicos: para un uso intensivo conviene alojar los propios.
