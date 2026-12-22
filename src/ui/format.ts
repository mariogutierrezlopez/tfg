export const kmh = (ms: number) => `${Math.round(ms * 3.6)} km/h`;
export const metres = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2).replace(".", ",")} km` : `${Math.round(m)} m`);
export const decimal = (x: number, digits = 1) => x.toFixed(digits).replace(".", ",");
export const clock = (s: number) => {
  const minutes = Math.floor(s / 60);
  return `${String(minutes).padStart(2, "0")}:${(s - minutes * 60).toFixed(1).padStart(4, "0").replace(".", ",")}`;
};
