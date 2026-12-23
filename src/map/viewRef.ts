import type { View3D } from "../view3d/view";

/** Vista 3D abierta, si se ha llegado a cargar. */
export const viewRef: { current: View3D | null } = { current: null };
