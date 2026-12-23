# Formatos de los modelos

## Observación `tfg-sim/obs@1`

Todos los modelos reciben estas 32 variables, 10 veces por segundo. Los árboles las leen por nombre y en sus unidades. Las redes reciben el vector en este orden, dividido por la escala y acotado a [-1, 1]. Lo que no existe (sin vehículo delante, sin cruce) vale el máximo de su escala.

| # | Variable | Unidad | Escala | Significado |
|---|---|---|---|---|
| 0 | `speed` | m/s | 40 | Velocidad propia |
| 1 | `accel` | m/s² | 8 | Aceleración actual |
| 2 | `speed_limit` | m/s | 40 | Límite de la vía |
| 3 | `recommended_speed` | m/s | 40 | Velocidad aconsejada por curvas, límites y meteorología |
| 4 | `lane_index` | carril | 5 | Carril actual, 0 = derecha |
| 5 | `lane_count` | carriles | 5 | Carriles en mi sentido |
| 6 | `lateral_offset` | m | 4 | Desvío respecto al centro del carril, + izquierda |
| 7 | `heading_error` | rad | 1 | Ángulo respecto al carril |
| 8 | `curvature` | 1/m | 0.2 | Curvatura 10 m por delante, + izquierda |
| 9 | `leader_gap` | m | 100 | Hueco con el vehículo de delante |
| 10 | `leader_speed` | m/s | 40 | Velocidad del vehículo de delante |
| 11 | `left_exists` | 0/1 | 1 | Hay carril a la izquierda |
| 12 | `left_front_gap` | m | 100 | Hueco delante en el carril izquierdo |
| 13 | `left_rear_gap` | m | 100 | Hueco detrás en el carril izquierdo |
| 14 | `right_exists` | 0/1 | 1 | Hay carril a la derecha |
| 15 | `right_front_gap` | m | 100 | Hueco delante en el carril derecho |
| 16 | `right_rear_gap` | m | 100 | Hueco detrás en el carril derecho |
| 17 | `junction_distance` | m | 100 | Distancia a la próxima línea de detención |
| 18 | `signal_red` | 0/1 | 1 | Semáforo en rojo |
| 19 | `signal_yellow` | 0/1 | 1 | Semáforo en ámbar |
| 20 | `signal_remaining` | s | 60 | Segundos hasta que cambie el semáforo |
| 21 | `is_stop` | 0/1 | 1 | Próxima señal: stop |
| 22 | `is_yield` | 0/1 | 1 | Próxima señal: ceda el paso |
| 23 | `enters_roundabout` | 0/1 | 1 | El próximo cruce es la entrada a una glorieta |
| 24 | `conflict_time` | s | 20 | Segundos hasta que llega quien tiene prioridad |
| 25 | `conflict_occupied` | 0/1 | 1 | Hay un vehículo dentro de la zona de conflicto |
| 26 | `must_hold` | 0/1 | 1 | Las normas obligan a detenerse |
| 27 | `hold_distance` | m | 100 | Distancia al punto de detención obligatorio |
| 28 | `turn_left` | 0/1 | 1 | La ruta gira a la izquierda |
| 29 | `turn_right` | 0/1 | 1 | La ruta gira a la derecha |
| 30 | `route_shift` | carriles | 4 | Cambios de carril pendientes, + izquierda |
| 31 | `route_shift_distance` | m | 300 | Metros para completarlos |

## Árbol de decisión `tfg-sim/tree@1`

```json
{
  "format": "tfg-sim/tree@1",
  "name": "Mi árbol",
  "scope": "junction",
  "root": {
    "condition": { "feature": "must_hold", "operator": ">", "value": 0.5 },
    "true": { "action": "STOP" },
    "false": { "action": { "acceleration": 1.2, "laneChange": 0 } }
  }
}
```

- `scope` indica dónde decide el árbol: `always`, `junction` (a menos de 80 m de un cruce) o `roundabout`. Fuera de ahí conduce el modelo normativo.
- Operadores: `>`, `<`, `>=`, `<=`, `==`, `!=`.
- Casi parado y con el paso libre, el vehículo arranca aunque el árbol diga `STOP`, para que no se quede bloqueado.

| Acción | Efecto |
|---|---|
| `STOP` | Detenerse en la línea |
| `GO_AHEAD` | Seguir a la velocidad aconsejada |
| `T-ON` | Acelerar |
| `T-HOLD` | Mantener velocidad |
| `T-OFF` | Soltar el acelerador |
| `GD` | Reducir gradualmente |
| `LB-ON` | Frenar suave |
| `B-ON` | Frenar |
| `RND-IN` | Entrar en la glorieta |
| `RND-MD` | Circular por la glorieta |
| `{ "acceleration": n }` | Aceleración exacta en m/s², con `laneChange` opcional (-1 derecha, 1 izquierda) |

Los árboles de la primera versión (`examples/arboles`) se importan tal cual, con ámbito `roundabout`. Sus ramas sin definir valen `STOP`, como antes. El significado de `Dist_YL` (a 5 m o menos), `Dist_YN` (a 15 m o menos) y de las acciones `GD`, `T-OFF`, `LB-ON` y `RND-*` es una interpretación: si no es la correcta, se cambia en `src/core/drivers/tree.ts`.

## Red neuronal ONNX `tfg-sim/onnx@1`

Un fichero `.onnx` y, junto a él, una ficha `.json` con el mismo nombre:

```json
{
  "format": "tfg-sim/onnx@1",
  "name": "Mi red",
  "observation": "tfg-sim/obs@1",
  "action": "continuous",
  "accelerationRange": [-5, 3]
}
```

| Campo | Valores |
|---|---|
| `observation` | `tfg-sim/obs@1`: entrada [lote, 32]. `highway-env/kinematics`: entrada [lote, 5, 5] o [lote, 25] |
| `action` | `continuous`: aceleración y, opcionalmente, cambio de carril, en [-1, 1]. `highway-env/discrete-meta`: 5 valores Q, se elige el mayor cada segundo |
| `accelerationRange` | m/s² que corresponden a -1 y 1 |
| `targetSpeeds` | Velocidades en m/s entre las que saltan `FASTER` y `SLOWER` |

Sin ficha, el simulador deduce el formato por las dimensiones. Con `continuous`, el cambio de carril se activa por encima de 0,5 (izquierda) o por debajo de -0,5 (derecha).

## Escenario `tfg-sim/scenario@1`

Es lo que produce «Guardar»: calles, señales cambiadas, vehículos, tráfico, calzada y semilla. Los de `public/scenarios` sirven de ejemplo.

`traffic` admite, además de `flow` (vehículos por hora), `driver` y `maxVehicles`:

| Campo | Significado |
|---|---|
| `pedestrians`, `cyclists` | Cuántos por hora en toda la zona. Son un supuesto de quien hace el escenario |
| `supervised` | `false` quita el supervisor a todo el tráfico |
| `demand` | Rutas con su peso: `edges` es la lista de tramos y cada ruta los cita por posición en `path`, con sus veh/h en `flow`. Si falta, los viajes se sortean según la importancia de las calles |

## Calibración `tfg-sim/calibration@1`

`public/calibration/<zona>.json`, que escribe `npm run madrid:calibrate`. Lo muestra la pestaña «Métricas» del escenario calibrado.

| Campo | Contenido |
|---|---|
| `source` | Texto de atribución, licencia y ficheros de origen |
| `hour`, `days` | Hora y días usados, separados en calibración y validación |
| `search` | Parámetros del IDM probados, con su GEH medio |
| `results` | Ajuste sin calibrar (`before`), con el IDM calibrado (`idm`) y además con la demanda ajustada (`after`) |
| `stations` | Por sensor: intensidad medida, en los días reservados y simulada en cada caso, en veh/h |

## Grabación de sensores `tfg-sim/sensors@1`

El ZIP que descarga «Grabar sensores». `python/examples/ver_sensores.py` lo lee y sirve de ejemplo.

| Fichero | Contenido |
|---|---|
| `dataset.json` | Escenario, semilla, vehículo, frecuencia, configuración de los sensores, clases con su número y su color, y origen de coordenadas |
| `scenario.json` | El escenario completo, para repetir la grabación |
| `annotations.json` | Cajas en formato COCO |
| `frames/000000.json` | Instante, pose del vehículo y parámetros de la cámara y del lidar |
| `rgb/000000.png` | Imagen de la cámara, 8 bits por canal |
| `segmentation/000000.png` | PNG con paleta: el valor del píxel es el número de clase y al abrirlo se ve en color |
| `depth/000000.png` | Gris de 16 bits: distancia sobre el eje óptico, en centímetros. 0 es sin medida (cielo o fuera de alcance) |
| `lidar/000000.pcd` | Nube de puntos PCD 0.7 binaria: `x y z` en `float32` y `label` en `uint8` con el número de clase |

**Ejes.** El mundo está en metros desde `origin`: x al este, y al norte, z hacia arriba, con el suelo en z = 0. Los puntos del lidar van en los ejes del sensor: x delante, y a la izquierda, z arriba. La cámara usa los ejes de OpenCV: x a la derecha, y hacia abajo, z delante. El píxel (0, 0) empieza en la esquina superior izquierda.

**Fotograma.** `camera.intrinsics` es la matriz K de 3 × 3, sin distorsión. `camera.world_to_camera` y `lidar.lidar_to_world` son matrices de 4 × 4 por filas. Para llevar un punto del lidar a la imagen: `K · (world_to_camera · lidar_to_world · p)` y dividir entre z.

**Cajas.** `bbox` es `[x, y, ancho, alto]` de la parte visible, en píxeles. Además de los campos de COCO:

| Campo | Significado |
|---|---|
| `object_id` | El mismo objeto conserva su identificador entre fotogramas |
| `object_type` | `car`, `van`, `bus`, `pedestrian`, `signal`… |
| `visibility` | Parte de la silueta que no tapa nada, de 0 a 1 |
| `truncated` | La imagen corta el objeto |
| `distance` | Distancia en planta hasta su centro, m |

**Reproducibilidad.** El mismo escenario, semilla y configuración dan el mismo ZIP, byte a byte, en el mismo equipo. Las imágenes RGB pueden variar en algún píxel del borde entre tarjetas gráficas distintas. Los modelos importados por el usuario no van en el ZIP.

`npm run sensors -- goya --vehicle v1 --start 5 --seconds 10` graba lo mismo sin navegador y sin imágenes.
