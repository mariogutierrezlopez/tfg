/** Clases semánticas que distinguen la segmentación, las cajas y el lidar. El número es el valor que se exporta. */
export const CLASSES = [
  { id: 0, name: "unlabeled", label: "Otro suelo", color: "#51585f" },
  { id: 1, name: "road", label: "Calzada", color: "#804080" },
  { id: 2, name: "sidewalk", label: "Acera", color: "#f423e8" },
  { id: 3, name: "building", label: "Edificio", color: "#464646" },
  { id: 4, name: "vehicle", label: "Vehículo", color: "#00008e" },
  { id: 5, name: "pedestrian", label: "Peatón", color: "#dc143c" },
  { id: 6, name: "cyclist", label: "Ciclista", color: "#770b20" },
  { id: 7, name: "traffic_light", label: "Semáforo", color: "#faaa1e" },
  { id: 8, name: "traffic_sign", label: "Señal", color: "#dcdc00" },
  { id: 9, name: "vegetation", label: "Vegetación", color: "#6b8e23" },
  { id: 10, name: "sky", label: "Cielo", color: "#4682b4" },
] as const;

export type ClassName = (typeof CLASSES)[number]["name"];
export const CLASS_ID = Object.fromEntries(CLASSES.map((c) => [c.name, c.id])) as Record<ClassName, number>;
