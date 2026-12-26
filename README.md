# Simulador de conducción autónoma

**Un simulador de tráfico que funciona en el navegador, sobre calles reales de Madrid o de cualquier otra ciudad.** Sirve para probar modelos de conducción autónoma, compararlos con métricas y ver qué percibe cada coche. Es mi Trabajo de Fin de Grado, ampliado después con datos abiertos de tráfico, un agente de aprendizaje por refuerzo y una vista 3D con sensores.

[Pruébalo](#empezar) · [Vista 3D y sensores](#vista-3d-y-sensores) · [Arquitectura](#cómo-está-hecho) · [Calibración](#calibración-con-datos-de-madrid) · [Resultados](#comparación-de-modelos) · [Límites](#límites-conocidos)

<p align="center">
  <img src="docs/img/demo.gif" alt="Hora punta en el cruce de Goya con Alcalá" width="800"><br>
  <sub>Hora punta en Goya con Alcalá, con la demanda ajustada a los aforos de Madrid. A 2,5 veces la velocidad real. Mapa © OpenStreetMap, © OpenMapTiles.</sub>
</p>

## En breve

- **Calles reales.** Carriles, prioridades y semáforos salen de OpenStreetMap; las señales de Goya y Cuzco, del inventario del Ayuntamiento de Madrid. Hay coches, motos, autobuses, bicis y peatones.
- **Contrastado con datos reales.** En los 21 sensores usados para calibrar, el objetivo (GEH < 5) se cumple en el 100 % en hora valle y en el 90 % en hora punta. En los 7 reservados baja al 43 % y al 14 %, y [explico por qué](#calibración-con-datos-de-madrid).
- **Un agente propio.** Una red entrenada con PPO conduce en el navegador con ONNX. Frena con más suavidad que el modelo clásico, pero no lo supera y necesita un supervisor de seguridad.
- **Sensores virtuales.** Cámara, segmentación, profundidad, cajas y lidar, con exportación de datos etiquetados para visión artificial.
- **Reproducible.** La misma semilla da la misma simulación en 2D, en 3D y sin interfaz. Lo vigilan más de 240 pruebas automáticas.

| Área | Tecnologías |
|---|---|
| Interfaz y mapas | React 19, TypeScript, Zustand, MapLibre GL, three.js, Vite |
| Simulación | Núcleo propio en TypeScript, sin dependencias del navegador; Web Workers para los lotes |
| Aprendizaje automático | Python, Gymnasium, Stable-Baselines3 (PPO), highway-env, ONNX Runtime Web |
| Datos | OpenStreetMap, aforos y señales de Madrid, Catastro |
| Calidad | Vitest, pytest, ESLint |

<table>
  <tr>
    <td width="50%"><img src="docs/img/app-agente.jpg" alt="Un vehículo conducido por el agente RL, con su ruta, velocidad y aceleración"><br><sub><b>Agente RL</b> en Goya: su ruta, lo que decide y sus gráficas en vivo.</sub></td>
    <td width="50%"><img src="docs/img/app-comparar.jpg" alt="Panel de comparación de cuatro modelos de conducción"><br><sub><b>Comparación por lotes</b>: media y desviación típica con varias semillas.</sub></td>
  </tr>
  <tr>
    <td><img src="docs/img/zona-glorieta.jpg" alt="Glorieta de la UPM"><br><sub><b>Glorieta de la UPM</b>, el escenario original del TFG.</sub></td>
    <td><img src="docs/img/zona-cuzco.jpg" alt="Castellana y plaza de Cuzco"><br><sub><b>Castellana y Cuzco</b>, con laterales, túnel y carril bici.</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/img/carriles-senales.jpg" alt="Cruce de Goya con Velázquez: flechas en los carriles y señales verticales" width="800"><br>
  <sub>Goya con Velázquez. Las flechas indican lo que permite cada carril y las señales están donde dice el inventario municipal.</sub>
</p>

## Empezar

Requiere Node.js 22 o superior.

```bash
git clone https://github.com/mariogutierrezlopez/tfg.git
cd tfg
npm install
npm run dev
```

Abre http://localhost:5173, elige un escenario y pulsa reproducir. No necesita claves ni cuentas. La tecla **V** pasa a 3D.

<details>
<summary>Todas las órdenes</summary>

| Orden | Para qué |
|---|---|
| `npm test` | Pruebas del núcleo |
| `npm run lint` | Revisión de estilo |
| `npm run build` | Versión de producción en `dist/` |
| `npm run build:headless` | Núcleo sin interfaz, para Python |
| `npm run scenario:fetch -- nombre sur,oeste,norte,este` | Descarga una zona a `public/networks/` |
| `npm run surroundings:fetch` | Descarga edificios del Catastro y árboles de las zonas de la galería |
| `npm run signs:fetch -- goya` | Añade a una red de Madrid las señales del inventario municipal |
| `npm run sensors -- goya --vehicle v1` | Graba lidar, cajas y poses sin abrir el navegador |
| `npm run compare` | Repite la comparación de modelos (unos 4 minutos) |
| `npm run madrid:download` | Descarga los aforos de Madrid a `data/` |
| `python scripts/graficas.py` | Dibuja las gráficas de este documento |
| `npm run madrid:calibrate` | Repite la calibración (alrededor de una hora) |

</details>

Las variables de `.env.example` son opcionales: sirven para usar servidores propios.

## Vista 3D y sensores

<p align="center">
  <img src="docs/img/demo-3d.gif" alt="La cámara sigue a un coche por Goya en hora punta, con las ventanas de cámara, segmentación, profundidad y lidar" width="800"><br>
  <sub>Goya en hora punta, a velocidad real. El coche azul lleva los sensores; los puntos son los que mide su lidar.</sub>
</p>

La tecla **V** cambia entre 2D y 3D sin perder la posición, el zoom ni el vehículo elegido, y la **C** cambia de cámara: libre, detrás del coche o desde el puesto del conductor. Va a 120 FPS, el tope de la pantalla, con más de 200 vehículos en un MacBook Pro M2 Pro, y su código solo se descarga al activarla. Los edificios tienen su altura real, según las plantas del Catastro. El color de cada coche indica el modelo que lo conduce, y sus luces de freno e intermitentes son los de la simulación.

<table>
  <tr>
    <td width="50%"><img src="docs/img/vista3d-general.jpg" alt="Vista libre del cruce de Goya con Alcalá en 3D"><br><sub><b>Vista libre</b>: se puede girar, inclinar y acercar.</sub></td>
    <td width="50%"><img src="docs/img/vista3d-lluvia.jpg" alt="Vista desde el puesto del conductor con lluvia"><br><sub><b>Puesto del conductor</b>, con lluvia.</sub></td>
  </tr>
</table>

### Sensores

Elige un vehículo y activa «Sensores virtuales» en su panel. Se puede cambiar dónde van montados, la resolución, el campo de visión y la frecuencia.

| Sensor | Qué da |
|---|---|
| Cámara RGB | La imagen desde el coche, de 320 × 180 a 1280 × 720 |
| Segmentación | Un color fijo para cada una de las 10 clases, píxel a píxel |
| Profundidad | Distancia de cada píxel, en pasos de 1 cm |
| Cajas 2D | Clase, distancia y parte visible de cada objeto. Lo tapado por completo no genera caja |
| Lidar | De 16 a 128 canales, hasta 200 m y con ruido opcional. Cada punto lleva su clase |

![Vista 3D con las ventanas de los sensores y su panel](docs/img/vista3d-sensores.jpg)

### Grabar datos etiquetados

«Grabar sensores» descarga un ZIP con las imágenes en PNG, las cajas en formato COCO, el lidar en PCD y, por fotograma, el instante, la pose del coche y las matrices de la cámara. La grabación repite la simulación desde el principio, así que el mismo escenario, semilla y configuración dan el mismo fichero, byte a byte. El formato está en [docs/formatos.md](docs/formatos.md#grabación-de-sensores-tfg-simsensors1).

Este script lo lee y dibuja un fotograma:

```bash
python python/examples/ver_sensores.py sensores-goya-v1.zip --fotograma 0
```

![Un fotograma exportado: cajas, segmentación, profundidad y puntos del lidar sobre la imagen](docs/img/sensores-ejemplo.png)

El lidar y las cajas no necesitan navegador. Se graban con `npm run sensors` y se leen paso a paso desde Python con `env.unwrapped.sensors()`.

**Para qué sirven estas imágenes, y para qué no.** No son fotorrealistas: colores planos, sin texturas ni reflejos. Van bien para prototipos, para probar un sistema de percepción de principio a fin y para aleatorización de dominio. Un modelo entrenado solo con ellas no funcionará con fotos reales: harían falta técnicas de adaptación de dominio o un motor fotorrealista como [CARLA](https://carla.org).

## Cómo está hecho

```mermaid
flowchart TB
  OSM[OpenStreetMap] --> Red[Red de carriles,<br>prioridades y semáforos]
  Madrid[Aforos de Madrid] --> Cal[Calibración]
  Red --> Mundo
  Cal --> Mundo
  subgraph core [Núcleo en TypeScript, sin navegador]
    Mundo[Simulación<br>física a 50 Hz] --> Obs[Observación]
    Obs --> Modelo[Modelo de conducción<br>a 10 Hz]
    Modelo --> Sup[Supervisor de seguridad]
    Sup --> Mundo
  end
  Mundo --> UI[Vista 2D<br>React y MapLibre]
  Mundo --> V3D[Vista 3D<br>three.js]
  Cat[Catastro] --> Esc[Edificios y objetos]
  Esc --> V3D
  Esc --> Sen[Lidar y cajas]
  Mundo --> Sen
  V3D -->|cámara, segmentación<br>y profundidad| Zip[Datos etiquetados]
  Sen --> Zip
  Mundo --> Lotes[Lotes en Web Workers]
  Mundo <--> Gym[Entorno Gymnasium]
  HE[highway-env] --> PPO
  Gym --> PPO[Entrenamiento PPO]
  PPO -->|ONNX| Modelo
```

El núcleo (`src/core`) no conoce ni React ni el navegador. Por eso el mismo código se usa en la web, en los lotes, en la calibración y en Python.

| Carpeta | Contenido |
|---|---|
| `src/core/` | Red, física, conductores, percepción, supervisor, métricas y calibración |
| `src/core/scene/`, `src/core/sensors/` | Forma de cada objeto, edificios, proyección de la cámara, cajas, lidar y exportación |
| `src/view3d/` | Vista 3D e imágenes de los sensores. Se descarga solo al activarla |
| `src/map/`, `src/ui/`, `src/state/`, `src/data/` | Mapa, paneles, estado y descargas |
| `scripts/madrid/` | Descarga de aforos y calibración |
| `headless/`, `python/` | Núcleo por línea de órdenes y entorno Gymnasium |
| `ml/` | Entrenamiento, evaluación y exportación del agente |
| `tests/` | Pruebas del núcleo |

Los motivos de cada decisión, con las alternativas descartadas, están en [docs/decisiones.md](docs/decisiones.md).

## Modelos de conducción

| Modelo | Cómo decide |
|---|---|
| Normativo, Prudente, Decidido | IDM: acelera según la velocidad deseada y el hueco con el de delante. MOBIL: cambia de carril si gana más de lo que molesta |
| Calibrado | El normativo con los parámetros ajustados a Madrid |
| highway-env IDM | Réplica del `IDMVehicle` de [highway-env](https://github.com/Farama-Foundation/HighwayEnv), contrastada con la biblioteca. No conoce las señales |
| Agente RL | Red de dos capas entrenada con PPO |
| Los tuyos | Árboles de decisión JSON y redes ONNX. Ver [docs/formatos.md](docs/formatos.md) |

Todos reciben la misma observación de 32 variables.

### Las ecuaciones

**Seguir al de delante: IDM** (Treiber, 2000). La aceleración sale de comparar la velocidad $v$ con la deseada $v_0$, y el hueco $s$ con el que haría falta, $s^{\ast}$:

```math
\dot v = a\left[1-\left(\frac{v}{v_0}\right)^{4}-\left(\frac{s^{\ast}}{s}\right)^{2}\right],
\qquad
s^{\ast} = s_0 + \max\!\left(0,\; vT + \frac{v\,\Delta v}{2\sqrt{ab}}\right)
```

$T$ es la separación en segundos, $s_0$ la distancia en parado, $a$ y $b$ la aceleración y la frenada cómodas, y $\Delta v$ lo rápido que se acerca al de delante.

| | $T$ | $s_0$ | Viveza de $a$ y $b$ | Velocidad deseada |
|---|---|---|---|---|
| Normativo | 1,4 s | 2 m | × 1 | 100 % del límite |
| Calibrado con Madrid | 0,8 s | 2 m | × 1,3 | 92 % del límite |

**Cambiar de carril: MOBIL** (Kesting, 2007). Se cambia si lo que se gana compensa lo que se molesta al que viene detrás en el otro carril:

```math
\underbrace{\tilde a_{c}-a_{c}}_{\text{lo que gano}} \;+\; p\,\underbrace{\tilde a_{n}}_{\text{lo que freno al otro}} \;>\; \Delta a_{\min},
\qquad \tilde a_{n} > -b_{\text{seg}}
```

con una cortesía $p$ de 0,3, una ganancia mínima $\Delta a_{\min}$ de 0,35 m/s² y una frenada impuesta $b_{\text{seg}}$ de 2 m/s² como máximo.

**No chocar: supervisor.** Va aparte del modelo y corrige cualquier orden que lo lleve a chocar o a saltarse una señal. Se basa en la velocidad máxima desde la que aún se puede parar detrás de otro que va a $v_l$ y está a una distancia $g$, con tiempo de reacción $\tau$ (Gipps y Krauss):

```math
v_{\text{seg}} = -b\tau + \sqrt{(b\tau)^2 + v_l^{2} + 2bg}
```

Se puede quitar, y cuenta cuántas veces interviene.

**Mover el coche: modelo bicicleta dinámico**, a 50 Hz, con deriva $\alpha$ en cada eje y agarre $\mu$ según la calzada:

```math
\begin{aligned}
m(\dot v_x - v_y\omega) &= F_x - F_{yf}\sin\delta - \tfrac12\rho C_dA\,v_x^2 - C_r m g \\
m(\dot v_y + v_x\omega) &= F_{yf}\cos\delta + F_{yr} \\
I_z\dot\omega &= l_f F_{yf}\cos\delta - l_r F_{yr}
\end{aligned}
\qquad
F_{y} = -F_{\max}\tanh\!\left(\frac{C_\alpha\,\alpha}{F_{\max}}\right)
```

La tangente hiperbólica satura la fuerza: con nieve, $F_{\max}$ baja y el coche se va recto si entra rápido en una curva.

## Calibración con datos de Madrid

El Ayuntamiento publica cuántos coches pasan por cada sensor. La calibración busca rutas, semáforos y conductor que den esas mismas cifras en 28 sensores de Goya, en dos horas: la punta (8–9 h) y una valle (22–23 h).

![Tráfico simulado frente a medido en cada sensor](docs/img/calibracion.png)

El error se mide con el **GEH**, que tiene en cuenta que fallar por 50 coches es grave en una calle de 100 y nada en una de 3000. Con $s$ simulado y $o$ observado:

```math
\mathrm{GEH} = \sqrt{\frac{2\,(s-o)^2}{s+o}}
\qquad\text{objetivo: } \mathrm{GEH}<5 \text{ en el } 85\,\% \text{ de los sensores}
```

| Sensores con GEH < 5 | Valle, sin calibrar | Valle, final | Punta, sin calibrar | Punta, final |
|---|---|---|---|---|
| 21 para calibrar | 95 % | **100 %** | 57 % | **90 %** |
| 7 reservados | 43 % | **43 %** | 14 % | **14 %** |
| 28, en 9 días reservados | 75 % | **86 %** | 50 % | **71 %** |

**El objetivo se cumple en los sensores usados para calibrar, no en los reservados.** Por eso no se puede dar por buena en calles sin sensor. La demanda y el conductor se ajustaron con una versión anterior de las reglas de carril; las cifras son de la actual, sin volver a ajustar.

Tres pasos:

**1. Demanda.** Entre todos los repartos de viajes que cuadran con los aforos, el más parecido al de partida (máxima entropía, Van Zuylen y Willumsen, 1980). El flujo de cada ruta $r$ es el inicial por un factor de cada sensor $k$ por el que pasa:

```math
q_r = q_r^{0}\prod_{k \in r} X_k,
\qquad \sum_{r \ni k} q_r = o_k
```

**2. Semáforos.** Sus tiempos no se publican, así que se calculan con el ciclo de Webster (1958). $L$ es el tiempo perdido por ciclo e $Y$ la suma de las cargas de cada fase:

```math
C = \frac{\tfrac32 L + 5}{1 - Y},
\qquad
Y = \sum_{\text{fases}} \max_{M}\; \frac{\sum_{m\in M} e_m q_m}{n_M\,S}
```

$M$ es cada grupo de movimientos que comparte $n_M$ carriles, $e_m$ el peso de un giro y $S$ la saturación, 1750 veh/h por carril.

**3. Conductor.** El IDM con menor GEH medio en las dos horas y, después, un ajuste de la demanda.

**Lo que se aprendió.** La primera calibración colapsaba con cualquier conductor y se quedaba en el 52 % en punta. El fallo no era el IDM: los verdes repartían el tráfico de una calle entre todos sus carriles, aunque solo uno llevara a la salida. Había accesos al 154 % de su capacidad.

**Por qué fallan los sensores reservados.** Hay 21 medidas y cientos de rutas posibles, así que muchos repartos distintos cuadran igual de bien. Antes incluso de simular, la demanda estimada en punta ya solo acierta 3 de los 7 reservados. Además, en punta el ajuste final mejora los sensores usados y sube el GEH medio de los reservados de 9,3 a 11,0: es sobreajuste. Haría falta una matriz origen-destino o más sensores.

## Comparación de modelos

![Velocidad, ayudas del supervisor y choques de cada modelo](docs/img/comparacion.png)

Escenario de Goya con todo el tráfico conducido por el mismo modelo. Media ± desviación típica de 10 semillas, 5 minutos medidos en cada una. Se repite con `npm run compare`.

| Modelo | Supervisor | Velocidad, km/h | Retraso, s/km | Conflictos | Choques | Infracciones | Ayudas |
|---|---|---|---|---|---|---|---|
| Normativo | Sí | 21,0 ± 0,2 | 83 ± 1 | 4 ± 2 | 0,0 ± 0,0 | 0,0 ± 0,0 | 16 ± 8 |
| Prudente | Sí | 19,9 ± 0,4 | 92 ± 3 | 1 ± 2 | 0,0 ± 0,0 | 0,1 ± 0,3 | 10 ± 7 |
| Decidido | Sí | 21,7 ± 0,3 | 77 ± 2 | 59 ± 9 | 0,0 ± 0,0 | 0,1 ± 0,3 | 2 ± 2 |
| Calibrado | Sí | 20,9 ± 0,4 | 83 ± 2 | 69 ± 9 | 0,0 ± 0,0 | 0,0 ± 0,0 | 2 ± 1 |
| highway-env IDM | Sí | 20,4 ± 1,0 | 88 ± 9 | 11 ± 5 | 0,0 ± 0,0 | 5,9 ± 2,5 | 535 ± 52 |
| Agente RL | Sí | 16,7 ± 0,8 | 127 ± 10 | 54 ± 9 | 0,0 ± 0,0 | 0,2 ± 0,4 | 406 ± 51 |
| highway-env IDM | No | 38,5 ± 0,4 | 6 ± 1 | 60 ± 17 | 27,1 ± 4,7 | 330,2 ± 21,9 | – |
| Agente RL | No | 20,5 ± 0,8 | 89 ± 6 | 51 ± 10 | 27,0 ± 3,5 | 117,9 ± 15,5 | – |

- Sin supervisor, los cuatro modelos basados en IDM y MOBIL apenas cambian; highway-env y el agente, sí. highway-env no conoce las señales, y el agente se entrenó entre tráfico normativo, no rodeado de copias suyas.
- Conducir pegado se paga en seguridad: «Decidido» y «Calibrado» multiplican los conflictos por más de 15 frente al normativo.
- La velocidad de highway-env sin supervisor no es una ventaja: se salta los semáforos.

Los datos completos, con todas las métricas, están en [docs/resultados/comparacion-goya.json](docs/resultados/comparacion-goya.json). En la aplicación, la pestaña «Comparar» hace lo mismo con cualquier zona y exporta a CSV y JSON.

## Agente RL

Red de dos capas entrenada con **PPO**, que mejora la política sin alejarse demasiado de la anterior en cada paso:

```math
L(\theta) = \mathbb{E}_t\!\left[\min\!\left(r_t(\theta)\,\hat A_t,\; \mathrm{clip}\big(r_t(\theta),\,1-\varepsilon,\,1+\varepsilon\big)\,\hat A_t\right)\right],
\qquad
r_t(\theta) = \frac{\pi_\theta(a_t\mid o_t)}{\pi_{\theta_{\text{ant}}}(a_t\mid o_t)}
```

La recompensa de cada décima de segundo premia avanzar y castiga lo peligroso. En resumen, con $[\cdot]$ igual a 1 si ocurre, $b$ la frenada y $v_{\text{rec}}$ la velocidad recomendada:

```math
\begin{aligned}
R_t ={}& \tfrac{1}{10}\,\frac{v}{v_{\text{rec}}} \;-\; 30\,[\text{choque}] \;-\; 10\,[\text{infracción}] \;-\; 10\,[\text{desvío perdido}] \\
&-\; \tfrac{6}{100}\,\max(0,\,b-3)^2 \;-\; \tfrac{2}{100}\,|\Delta a| \;-\; \cdots
\end{aligned}
```

Todos los términos están en [ml/agent/reward.py](ml/agent/reward.py). Usa la misma observación de 32 variables que ve en el navegador. Aprende primero en avenidas al azar de highway-env y después en las calles del simulador. Resultado en 100 episodios con semillas fijas, solo él entre tráfico normativo:

| | Agente | Agente con supervisor | IDM | IDM con supervisor |
|---|---|---|---|---|
| Episodios con choque | 3 % | 0 % | 0 % | 0 % |
| Velocidad media | 26,7 km/h | 26,0 km/h | 27,1 km/h | 27,1 km/h |
| Recompensa media (desv. típica) | 68,5 (33,4) | 74,8 (27,6) | 84,1 (25,2) | 83,9 (25,2) |
| Semáforos en rojo | 19 | 0 | 0 | 0 |
| Desvíos perdidos | 19 | 17 | 4 | 4 |
| Frenadas bruscas por km | 0,54 | 0,45 | 1,10 | 1,12 |
| Ayudas del supervisor por km | – | 1,36 | – | 0,10 |

![Curvas de entrenamiento en las calles](ml/results/curvas-calles.png)

**No supera al IDM.** Frena con más suavidad, pero sin supervisor choca alguna vez, pierde más desvíos y en Goya se salta un semáforo por kilómetro. Con el supervisor no hubo choques ni infracciones. El detalle por zonas y lo que habría que probar está en [ml/README.md](ml/README.md#resultados).

Para reentrenarlo, ver [ml/README.md](ml/README.md). Para usar el simulador como entorno propio:

```python
import gymnasium as gym
import tfg_sim  # pip install -e python, tras npm run build:headless

env = gym.make("tfg-sim-v0", scenario="goya", observation="tfg", action="continuous")
obs, info = env.reset(seed=0)
```

## Publicar en Vercel

Es una web estática: Vercel detecta Vite y no hay que configurar nada más. El modelo ONNX va incluido, y `ml/`, `python/` y los datos brutos se quedan fuera (`.vercelignore`).

## Límites conocidos

- Los tiempos de los semáforos y las cantidades de peatones y ciclistas son supuestos: no se publican. La interfaz lo indica.
- Donde OpenStreetMap no indica la prioridad, se deduce de la importancia de las calles.
- Solo se simula la circulación por la derecha.
- El carril bus no está reservado: circulan todos por él, y sus señales no se muestran.
- El inventario de señales no dice hacia dónde mira cada una: se deduce. Fuera de Madrid se deducen también las señales.
- La calibración no alcanza el objetivo en los sensores reservados. En punta, además, las colas crecen: al acabar esperan fuera unos 300 vehículos.
- En hora punta hay algún choque a baja velocidad, incluso con supervisor: alrededor de uno por cada 20 minutos simulados con cientos de coches. Los vehículos largos se abren en los giros muy cerrados.
- Con tráfico muy denso puede haber bloqueos. Se deshacen retirando un vehículo, y las métricas lo cuentan.
- La misma semilla se repite exactamente en el mismo navegador; entre navegadores distintos puede variar el último decimal.
- La vista 3D es plana: todo está a la altura cero, también los túneles y los pasos elevados. La anchura de las aceras es un supuesto.
- El lidar no ve los tejados, no simula el giro del cabezal ni la intensidad del rebote, y no distingue acera de calzada.
- Las imágenes exportadas se repiten byte a byte en el mismo equipo; con otra tarjeta gráfica puede cambiar algún píxel.
- El agente RL no es seguro sin supervisor, y fuera de estas calles rinde peor.
- La nota de 0 a 100 al comparar un vehículo es una escala propia, no una medida homologada.

## Uso de IA en el desarrollo

Este proyecto se ha desarrollado con la ayuda de Claude Code (Anthropic) como asistente de programación. El diseño, las decisiones técnicas, la revisión del código y la validación de los resultados son míos. Los motivos de cada decisión están en [docs/decisiones.md](docs/decisiones.md).

## Datos, licencias y créditos

- Tráfico: **Origen de los datos: Ayuntamiento de Madrid**, [intensidad de tráfico](https://datos.madrid.es/dataset/208627-0-transporte-ptomedida-historico), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.es). Elaboración propia a partir de los laborables de noviembre de 2026.
- Señales verticales: **Origen de los datos: Ayuntamiento de Madrid**, [señalización vertical](https://datos.madrid.es/dataset/300273-0-senales-verticales), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.es). Fichero del 10 de julio de 2026, filtrado y con los códigos simplificados. Los dibujos son propios.
- Alturas de los edificios: **Dirección General del Catastro**, [servicio INSPIRE de edificios](https://www.catastro.hacienda.gob.es/webinspire/index.html), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.es). Transformadas a partir del número de plantas. En las zonas que se descargan al momento son de OpenStreetMap.
- Vista 3D y ZIP: [three.js](https://threejs.org) y [fflate](https://github.com/101arrowz/fflate), con licencia MIT. Los modelos 3D son propios.
- Calles y mapa: © colaboradores de [OpenStreetMap](https://www.openstreetmap.org/copyright) (ODbL). Teselas de [OpenFreeMap](https://openfreemap.org), buscador [Photon](https://photon.komoot.io) y descargas por [Overpass](https://overpass-api.de). Son servicios públicos: para un uso intensivo conviene alojar los propios.
- Entrenamiento: [highway-env](https://github.com/Farama-Foundation/HighwayEnv), [Gymnasium](https://gymnasium.farama.org/) y [Stable-Baselines3](https://github.com/DLR-RM/stable-baselines3), todos con licencia MIT.
- Código: licencia MIT, ver [LICENSE.md](LICENSE.md).
