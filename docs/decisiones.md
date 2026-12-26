# Decisiones técnicas

Qué se decidió, por qué y qué alternativas había. Los supuestos (lo que no sale de un dato) se marcan como tales.

## Reproducibilidad

**Paso fijo.** La física avanza a 50 Hz y las decisiones a 10 Hz, sin relación con los FPS. La pantalla acumula tiempo real y ejecuta los pasos que toquen; si el equipo no da abasto, la reproducción va más lenta, pero no se salta ni agranda pasos. Alternativa descartada: integrar con el tiempo entre fotogramas, que cambia el resultado en cada equipo.

**Una sola fuente de azar.** Todo lo aleatorio sale de un generador con semilla (mulberry32) guardada en el escenario. `Math.random` solo se usa para proponer una semilla nueva en la interfaz. `tests/determinism.test.ts` compara la telemetría byte a byte: a 60 FPS y 1x, a 144 FPS y 8x, y con FPS irregulares da lo mismo que sin renderizar.

**Límite conocido.** La garantía es para el mismo motor de JavaScript. `Math.sin` o `Math.exp` pueden diferir en el último bit entre navegadores, y un sistema con tantas interacciones amplifica esa diferencia.

**Web Worker solo para los lotes.** Un paso en vivo cuesta alrededor de 1 ms con 68 vehículos, así que sacarlo del hilo principal añadiría copias de estado sin ganar nada. Los lotes sí ocupan el procesador durante segundos.

## Supervisor de seguridad

Va aparte del modelo de conducción y puede corregir cualquier orden. Así se puede probar un modelo poco fiable y medir cuántas veces hubo que rescatarlo. `tests/supervisor.test.ts` lo comprueba con un modelo que acelera siempre: sin supervisor choca, con él no.

## Métricas

**Definiciones.** Velocidad media espacial (distancia total entre tiempo total), que no se sesga hacia los rápidos como la media de velocidades puntuales. Retraso: tiempo de viaje menos el que costaría recorrer lo mismo a la velocidad aconsejada en cada punto, igual que `timeLoss` en SUMO. Se da por viaje completado y por kilómetro. El segundo incluye a quien no ha llegado, porque con atasco los viajes que terminan son los afortunados.

**Conflictos.** Dos vehículos que chocarían en menos de 1,5 s si mantuvieran su velocidad (umbral habitual de SSAM, de la FHWA). Se mide contra el de delante y también proyectando las trayectorias en los cruces. Cada pareja cuenta una vez hasta pasar 2 s sin conflicto. Un choque es demasiado raro para comparar modelos con pocas tandas; un conflicto, no.

**Bloqueos a la vista.** El simulador retira vehículos para deshacer un bloqueo y descarta entradas si no caben. Esconderlo haría parecer fluida una red colapsada, así que se muestran los bloqueados, los retirados y los que no pudieron entrar.

**Comparación por lotes.** Todos los modelos ven las mismas semillas, con lo que las diferencias se deben al modelo y no al tráfico. Se descarta un minuto inicial. Se da la desviación típica muestral. Las tandas se reparten entre Web Workers y el resultado no depende del reparto.

**Qué enseñó.** La primera comparación dio 347 ayudas del supervisor para «Prudente», frente a 21 del normativo. El perfil de velocidad en curva supone una frenada que ese estilo no se permitía. Se corrigió el estilo y quedó una prueba.

## Carriles y señales

**Qué carril gira.** Manda la etiqueta `turn:lanes` de OpenStreetMap. Un carril sin flecha se trataba como «vale para todo», así que se podía girar a la izquierda desde el centro. Ahora solo sirve para seguir recto. Sin etiquetas, cada giro sale del carril de su lado. Si el del borde no tiene flecha (suele ser de bus, y aquí circulan todos por él), el giro se hace desde el borde: de otro modo, se cruzaría por delante de quien sigue recto. Una prueba recorre las cuatro zonas y comprueba que ningún giro cruza la trayectoria del carril de al lado.

**Cuándo se cambia de carril.** Los cambios que no pide la ruta tienen que acabar 10 m antes del cruce, y entre dos pasan al menos 10 s. Antes, MOBIL iba y volvía por ganancias mínimas y muchos cambios terminaban dentro del cruce. En 150 s de Goya en hora punta:

| | Antes | Después |
|---|---|---|
| Cambios por km | 4,8 | 2,9 |
| Sin acabar al llegar al final del tramo | 251 | 41 |
| Ida y vuelta en menos de 15 s | 248 | 50 |

De los 41 sin acabar, 35 están donde la calle sigue recta sin cruce, y ahí no molestan; los otros 6 son obligados por la ruta o empezaron con sitio justo. Casi todos los de ida y vuelta ocurren entre los 10 y los 15 s. Se descartó prohibir todo cambio cerca del cruce: quien necesita girar y no encuentra hueco bloquearía la calle.

**Flechas del suelo.** Se pintan a partir de los giros que la simulación permite, no de la etiqueta: lo que se ve es lo que hacen los coches. El carril que sobra y solo tiene salida de emergencia no lleva flecha. No pisan los pasos de cebra: si el tramo es corto, van en el anterior.

**Señales verticales.** En Goya y Cuzco son las del [inventario municipal](https://datos.madrid.es/dataset/300273-0-senales-verticales): posición real del poste y código del catálogo. No dice hacia dónde mira cada una, así que se orientan hacia quien llega por la calle más cercana. Como control, más del 80 % de las «entrada prohibida» reales están donde la red tiene el final de una calle de sentido único, y con la misma orientación. El inventario solo cubre Madrid: en las demás zonas se deducen de las reglas de OpenStreetMap (sentidos, giros prohibidos, límites, glorietas y pasos), y la interfaz lo marca como supuesto.

Se omiten carga y descarga, reservas y carteles, que no regulan la circulación. Las de carril bus también, porque la simulación no lo reserva: mostrarlas sería enseñar una norma que los coches incumplen.

**Las señales no cambian la simulación.** Los coches ya cumplen esas reglas por la red. Son información para quien mira y objetos para los sensores.

## Peatones y ciclistas

**De dónde salen.** Los pasos son los nudos `crossing` de OpenStreetMap, y las vías ciclistas, las calles `cycleway` y las etiquetas `shared_lane` o `lane`. Un peatón o una bici de carril segregado recorre un trayecto propio que corta los carriles. En los ciclocarriles, la bici es un vehículo más, porque es así como circula: los coches la siguen o la adelantan. Los carriles bici pintados se tratan igual que los ciclocarriles.

**Quién pasa.** Sin semáforo, el peatón y la bici tienen prioridad, y el coche cede si puede hacerlo sin frenar de golpe. El peatón solo sale si quien viene puede parar o no va a coincidir con él. Con semáforo, espera a que estén en rojo las fases que cruzan su paso de frente y le quede tiempo para llegar; quien gira le cede el paso. Alternativa descartada: un modelo de fuerzas sociales. Aporta realismo dentro de la acera, que aquí no se simula, y no cambia lo que ve el conductor.

**La línea de detención se retrasa** hasta quedar antes del paso, y ningún coche para encima de uno si puede evitarlo.

**Mismo tráfico con y sin peatones.** Usan un azar aparte, así que se puede medir su efecto sin que cambien los coches que llegan.

**Conflicto con un peatón o ciclista:** llegar a su altura en menos de 1,5 s y necesitar además más de 3 m/s² para parar. Sin la segunda condición, cualquier frenada normal ante un paso contaría.

**Supuestos.** Los peatones por hora los elige el usuario: no hay recuentos abiertos por cruce. Tampoco se publican los tiempos de los semáforos. Ambos llevan la etiqueta «Supuesto» en la interfaz.

**Las llegadas hacen cola.** Antes, un coche que no cabía al entrar se perdía, y la demanda real quedaba por debajo de la pedida sin avisar. Ahora espera fuera y se muestra cuántos hay.

## Datos reales de Madrid

**Qué se mide.** Intensidad de los sensores del Ayuntamiento (datos abiertos, CC BY 4.0) en los laborables de noviembre de 2026, en la zona de Goya. Hay dos horas: la punta (de 8 a 9) y una valle. Aquí no hay valle a mediodía, porque de 8 a 21 h el tráfico apenas baja, así que se usa de 22 a 23 h, con un 60 % del tráfico de la punta. Los ficheros originales no están en el repositorio: `npm run madrid:download` los baja. Se guardan solo los resultados.

**GEH y no solo porcentaje.** Fallar por 50 coches es grave en una calle de 100 y nada en una de 3000. GEH pondera las dos cosas: `√(2(s−o)²/(s+o))`. El objetivo habitual (DMRB, FHWA) es GEH < 5 en el 85 % de los sensores.

**Demanda por rutas.** El Ayuntamiento publica cuántos coches pasan, no de dónde vienen. Se reparten viajes entre rutas razonables hasta que sus sumas cuadran con los aforos, corrigiendo lo menos posible el reparto inicial (máxima entropía, Van Zuylen y Willumsen, 1980). Alternativa descartada: ajustar entradas y giros a mano, que ni se repite ni se defiende.

**Dos comprobaciones con datos reservados.** Uno de cada cuatro sensores y la mitad de los días no se usan para calibrar. Un buen ajuste en los sensores usados dice poco: hay muchas más rutas que sensores.

**Semáforos: supuesto.** Los tiempos reales no se publican. Se calculan para esa demanda con el ciclo de Webster (1958), verdes proporcionales a la carga y desfases que acompañan al pelotón.

**La saturación se midió aparte.** En un semáforo aislado, un carril que sigue recto descarga entre 1530 y 1960 vehículos por hora de verde según el conductor, dentro de lo habitual en la práctica (1800–1900). Para los verdes se usa 1750. Un giro cuenta como 1,25, y más si cede a los que vienen de frente.

**Capacidad por grupos de carriles.** La primera calibración colapsaba con cualquier conductor, y eso descartaba al IDM como causa. El error estaba en repartir el tráfico de una calle entre todos sus carriles: si 700 coches van a una salida que solo se toma desde un carril, van todos por él. Había accesos al 154 % de su capacidad que el plan daba por buenos. Ahora manda el grupo de carriles más cargado, como en el Highway Capacity Manual. La demanda y los verdes se buscan juntos, y ningún grupo pasa del 90 %: esos viajes van por otras rutas que también cuadran con los aforos.

**Bifurcaciones.** El mismo análisis destapó un fallo de la red: en Alcalá, a la calle principal solo se llegaba desde uno de los dos carriles. La red lo resuelve ahora por ángulo y número de carriles, y tiene su prueba.

**Entrar en la red sin chocar.** Con cola en el borde, los coches aparecían a 34 km/h con otro parado a 5 m, y ningún supervisor puede evitar ese choque. Ahora entran a una velocidad desde la que pueden parar. `tests/entry.test.ts` lo reproduce.

**Qué se ajusta del IDM.** Separación en tiempo, distancia parado, viveza al acelerar y frenar, y velocidad deseada. Es un solo conductor para las dos horas: con uno por hora se estaría ajustando el ruido. El IDM no tiene tiempo de reacción: supone que se reacciona al instante. Lo más cercano es la separación en tiempo `T`, que es la que decide cuántos coches caben por hora. La velocidad deseada apenas se puede deducir de estos sensores, porque los urbanos no publican velocidad. No se permite superar el límite.

**Después, la demanda.** Si con el mejor IDM la simulación se queda corta en un sensor, se pide más tráfico en sus rutas, como mucho un 40 % más de lo medido. Pedir más ya no sería demanda, sino cola.

**Ruido.** Con una ventana corta, el azar de las llegadas basta para suspender: la desviación del GEH es de unos 3,5 en 5 minutos y de 1 en una hora. Por eso el resultado final suma una hora entre tres semillas distintas de las usadas para ajustar.

**Resultado y limitación.** En valle, el 100 % de los sensores de calibración cumple GEH < 5; en punta, el 90 %. En los 7 reservados, el 43 % y el 14 %. No se hizo otro intento porque el límite está en los datos: con 21 medidas y cientos de rutas, la demanda estimada para la punta falla 4 de los 7 reservados antes de simular nada. En punta, el ajuste de demanda empeora los reservados (GEH medio de 9,3 a 11,0), señal clara de sobreajuste. Lo que ayudaría es una matriz origen-destino o más sensores, no más vueltas al ajuste.

**Medido otra vez, sin reajustar.** Al corregir los carriles se repitió la medida con la demanda, los semáforos y el conductor que ya había (`npm run madrid:calibrate -- evaluar`). En punta, los sensores de calibración pasaron del 81 % al 90 % y los reservados, del 29 % al 14 %; en valle, estos bajaron del 57 % al 43 %. Con 7 sensores reservados, cada uno son 14 puntos.

**¿Chocan más con las nuevas reglas de carril?** En las 18 simulaciones de la calibración, los choques pasaron de 10 a 17, así que se compararon las dos versiones en hora punta con las mismas 8 semillas (cuatro de 900 s y cuatro de 1600 s). Salen 6 con la antigua y 7 con la nueva, con la última simulación detenida poco antes de acabar. No se aprecia diferencia, aunque son pocos casos. En la versión nueva, ninguno fue durante un cambio de carril.

La mayoría se repite en tres cruces. En los dos reproducidos paso a paso, una furgoneta se abre en un giro muy cerrado, a unos 10 km/h, e invade el carril de al lado: el supervisor supone que cada uno sigue su trayectoria. La forma de esos giros es la misma en las dos versiones. Para corregirlo habría que calcular el espacio que barre cada vehículo al girar, y eso obligaría a repetir todas las medidas.

## Agente de aprendizaje por refuerzo

**PPO y no DQN.** La aceleración es continua y DQN solo elige entre acciones fijas; con escalones de aceleración conduciría a tirones. PPO además aprovecha muchos entornos en paralelo y es poco sensible a los ajustes. SAC necesitaría menos simulación, pero aquí simular es barato y la red es lo caro.

**Dos entornos.** Primero, avenidas al azar en highway-env: enseñan lo básico con mucha variedad. Después, las calles del propio simulador, donde va a conducir. Entrenar solo en estas arriesgaba aprenderse cuatro sitios. highway-env no trae semáforos, stops ni prioridades, y se añadieron encima.

**Misma observación en los dos lados.** Python y TypeScript codifican el mismo vector y una prueba los compara con un fichero común. Es el fallo más típico al llevar un modelo a producción y no da ningún error: solo conduce mal.

**Distancias ampliadas.** En el vector, parar a 1 m o a 3 m de la línea son 0,01 y 0,03. La primera capa añade `exp(−d/10)` de cada distancia. Va dentro de la red, así que el formato no cambia.

**Exploración distinta para cada acción.** Con el mismo ruido en las dos, el agente cambiaría de carril sin parar a 10 decisiones por segundo. El del carril empieza en 0,2 y el de la aceleración en 0,45.

**Esperar vale lo mismo que avanzar.** Si parar en rojo valiera cero, con un descuento de 0,99 saltárselo saldría casi rentable. El resto de la recompensa se explica en `ml/agent/reward.py`.

**Un rival escrito a mano.** La evaluación compara el agente con un IDM que ve exactamente lo mismo. Sin esa referencia, un porcentaje de choques no significa nada.

## Vista 3D

**three.js y no deck.gl.** Los dos se integran con MapLibre. deck.gl pesa 261 kB comprimidos y three.js 149 kB con lo que se usa aquí. Además, los sensores necesitan dibujar la misma escena desde otra cámara y con otros colores (clase, distancia). En three.js eso es cambiar un número en el sombreador; en deck.gl habría que escribir una capa y un efecto por cada sensor. A cambio, el instanciado y el descarte de lo que no se ve se han hecho a mano (`src/view3d/stage.ts`).

**Edificios propios y no `fill-extrusion`.** La capa de MapLibre es más corta de escribir, pero solo se ve desde la cámara del mapa: la cámara del coche, la segmentación y el lidar no podrían usarla. Con edificios propios, todos miran la misma geometría.

**Alturas del Catastro.** En Goya, OpenStreetMap solo trae la altura de 60 de 888 edificios. El Catastro publica las plantas de cada parte de edificio con licencia CC BY 4.0, así que las cuatro zonas de la galería usan esos datos, a 3 m por planta más 1 m de cubierta. En las zonas que se descargan al momento valen `height` y `building:levels`; si no constan, se usa la mediana de la zona o unas plantas típicas según el tipo de edificio. La interfaz lo marca como supuesto.

**Una sola definición de cada objeto.** Un coche es una lista de prismas en `src/core/scene/shapes.ts`. De ahí salen la malla que se dibuja, el volumen que toca el lidar y las cajas. Con modelos descargados, el lidar mediría una cosa y la cámara vería otra. Tampoco hay licencias de terceros que citar.

**El suelo se pinta por capas.** Aceras, calzada y marcas están todas a la altura cero. En vez de separarlas unos milímetros, que de lejos parpadean, se dibujan por orden sin mirar la profundidad.

**Tres cámaras.** La libre es la del mapa, así que al cambiar entre 2D y 3D se conservan posición, zoom y giro. Las que siguen a un coche necesitan ver el horizonte, donde el mapa no tiene nada que dibujar; por eso pintan su propio suelo y su cielo encima. La inclinación libre se limita a 70° por lo mismo.

**Carga aparte.** El código del 3D se descarga al pulsar «3D». Una prueba compila la web y comprueba que ningún módulo de three.js entra en la carga inicial.

**Rendimiento.** Cada modelo se dibuja con una sola llamada para todos sus ejemplares, con una malla sencilla de lejos, y no se dibuja lo que queda fuera de la vista. Medido en un MacBook Pro M2 Pro con la versión de producción, a 1400 × 860 en pantalla de 120 Hz:

| Goya, hora punta | Vehículos | FPS | Peor fotograma |
|---|---|---|---|
| 2D | 220 | 120 | 9 ms |
| 3D, cámara libre | 239 | 120 | 9 ms |
| 3D, detrás del coche | 248 | 120 | 9 ms |
| 3D con los cuatro sensores | 256 | 116 | 17 ms |

120 es el tope de la pantalla, no del programa.

**Peso.** La carga inicial pasa de 397 a 409 kB comprimidos. El 3D son 162 kB aparte y los edificios de cada zona, entre 22 y 173 kB; solo se descargan al activarlo. La web entera pasa de 17,8 a 19,5 MB, de los que 14,8 son el intérprete de ONNX.

**Cambiar de vista es inmediato.** La inclinación era una animación de 350 ms, y seguir a un coche recoloca el mapa en cada fotograma, lo que la cancelaba: el 3D se quedaba plano. Ahora se aplica de golpe. Al volver a 2D se recupera el giro que tenía el mapa. Además, un error al dibujar ya no detiene el bucle, y si el sistema reinicia la tarjeta gráfica se pasa a 2D con un aviso.

**La vista solo lee.** Las pruebas reproducen Goya sin interfaz, con el dibujo 2D y con la escena 3D y sus sensores: la telemetría sale igual byte a byte.

## Sensores virtuales

**Unos se dibujan y otros se calculan.** La cámara, la segmentación y la profundidad salen de la tarjeta gráfica, con tres pasadas de la misma escena. El lidar y las cajas se calculan con rayos en `src/core/sensors`, sin navegador, para poder usarlos desde Python y desde la línea de órdenes. Otra opción era sacar el lidar del mapa de profundidad, pero hacen falta varias vistas para cubrir 360° y fuera del navegador no hay tarjeta gráfica.

**Rayos en el hilo principal.** Un barrido de 32 canales y 1° (11 520 rayos) tarda entre 2 y 6,5 ms. Las fachadas van en una rejilla y los objetos móviles en 360 sectores alrededor del sensor, así que cada rayo solo mira lo que tiene cerca. No hizo falta un worker ni una librería de colisiones.

**Un sensor por fotograma.** Con los cuatro en el mismo fotograma, cada captura daba un tirón de 33 ms. El mundo solo cambia cada 100 ms, así que en pantalla se reparten entre fotogramas seguidos y el peor baja a 17 ms. Al grabar no hace falta: ahí se capturan todos a la vez.

**Las cajas miden lo visible.** Cada objeto se sondea con una rejilla de hasta 28 × 28 rayos. Si ninguno llega, no hay caja; si llega una parte, la caja ciñe esa parte y se guarda qué fracción se ve. La alternativa, contar píxeles en una imagen con un identificador por objeto, es más exacta, pero ata las cajas a la tarjeta gráfica. El error es de un paso de la rejilla, y solo en los bordes tapados.

**Sin suavizar clases ni distancias.** Suavizar bordes mezcla colores: entre un coche y el cielo aparecería una clase que no existe. Solo se suaviza la imagen RGB.

**Profundidad en dos bytes.** Un gris de 8 bits da saltos de casi un metro a 200 m. El sombreador escribe centímetros en dos canales. Es la distancia sobre el eje óptico (la `z` de la cámara), como en las cámaras de profundidad reales, no la longitud del rayo.

**Miden en el instante de la decisión.** En pantalla los coches se suavizan entre dos decisiones; los sensores usan la posición exacta de la última. Por eso las frecuencias posibles son las que dividen a 10: 1, 2, 5 y 10 por segundo.

**Azar aparte.** El ruido del lidar tiene su propio generador, que sale de la semilla y del instante. Si usara el de la simulación, encender el lidar cambiaría el tráfico.

**Lo que no hacen.** Todo está en llano, a cota cero. El lidar no ve los tejados (por eso el sensor no pasa de 3,5 m), no simula el giro del cabezal ni la intensidad del rebote, y no distingue acera de calzada. Las aceras son una banda supuesta de 4 m.

## Exportación de datos

**La grabación repite la simulación.** Podría grabar lo que hay en pantalla, pero entonces el resultado dependería de cuándo se pulsa el botón y de los cambios hechos por el camino. En su lugar crea otro mundo con la misma semilla, avanza hasta el segundo pedido y captura desde ahí. Lo que se ve en pantalla no se toca. A cambio, empezar en el segundo 300 obliga a simular antes esos 300.

**Mismos bytes.** El ZIP lleva una fecha fija y los PNG se codifican en el propio proyecto, porque cada navegador comprime a su manera. Así basta comparar dos ficheros para saber si dos grabaciones son iguales. Una prueba graba dos veces y los compara. Lidar y cajas salen además idénticos desde la web y desde `npm run sensors`.

**fflate.** 5,5 kB comprimidos, licencia MIT, sirve para el ZIP y para los PNG, y escribe según llegan los fotogramas. JSZip pesa unas cinco veces más y guarda todo en memoria hasta el final.

**PNG con paleta para la segmentación.** El valor del píxel ya es el número de clase, listo para entrenar, y al abrir el fichero se ve en color. Con dos ficheros habría que mantenerlos de acuerdo.

**Formatos conocidos.** Cajas en COCO y nubes en PCD: los leen casi todas las herramientas. KITTI y nuScenes traen más estructura, pero obligan a rellenar campos que aquí no existen.

**Comprobación cruzada.** Se proyectaron 45 825 puntos de lidar sobre las imágenes exportadas: la distancia difiere 3 cm de mediana (el ruido del lidar es de 2 cm) y la clase coincide en el 99,4 %.

## Configuración

No hay claves: OpenStreetMap, Overpass, Photon y OpenFreeMap son públicos. Las URL se pueden cambiar con variables `VITE_*` (ver `.env.example`). Esas variables acaban en el navegador, así que nunca deben contener secretos.
