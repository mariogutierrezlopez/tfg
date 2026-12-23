import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const DATA = `${ROOT}data/madrid`;

const HOST = "https://datos.madrid.es/dataset";
/** Situación de los puntos de medida, noviembre de 2026. */
export const LOCATIONS = {
  url: `${HOST}/202468-0-intensidad-trafico/resource/202468-311-intensidad-trafico/download/pmed_ubicacion_11-2026.csv`,
  file: "pmed_ubicacion_11-2026.csv",
};
/** Intensidad cada 15 minutos de todos los puntos, noviembre de 2026. */
export const MONTH = {
  url: `${HOST}/208627-0-transporte-ptomedida-historico/resource/208627-163-transporte-ptomedida-historico/download/11-2026.zip`,
  file: "11-2026.zip",
};
export const ATTRIBUTION = {
  text: "Origen de los datos: Ayuntamiento de Madrid",
  license: "CC BY 4.0",
  licenseUrl: "https://creativecommons.org/licenses/by/4.0/deed.es",
  url: "https://datos.madrid.es/dataset/208627-0-transporte-ptomedida-historico",
};
