/**
 * Descarga los datos de tráfico del Ayuntamiento de Madrid (CC BY 4.0) a
 * `data/madrid`, que no se guarda en el repositorio.
 *
 *   npm run madrid:download
 */
import { createWriteStream, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DATA, LOCATIONS, MONTH } from "./source";

mkdirSync(DATA, { recursive: true });
for (const { url, file } of [LOCATIONS, MONTH]) {
  const target = `${DATA}/${file}`;
  if (existsSync(target)) {
    console.log(`Ya está: ${file}`);
    continue;
  }
  console.log(`Descargando ${url}`);
  const response = await fetch(url);
  if (!response.ok || !response.body) throw new Error(`El servidor respondió ${response.status}. Puede que el recurso haya cambiado de dirección.`);
  // Con otro nombre hasta el final: una descarga cortada no debe parecer completa.
  await pipeline(Readable.fromWeb(response.body as never), createWriteStream(`${target}.part`));
  renameSync(`${target}.part`, target);
  console.log(`  ${(statSync(target).size / 1e6).toFixed(1)} MB`);
}
