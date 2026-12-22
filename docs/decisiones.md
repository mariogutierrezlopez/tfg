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

## Configuración

No hay claves: OpenStreetMap, Overpass, Photon y OpenFreeMap son públicos. Las URL se pueden cambiar con variables `VITE_*` (ver `.env.example`). Esas variables acaban en el navegador, así que nunca deben contener secretos.
