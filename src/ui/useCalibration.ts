import { useEffect, useState } from "react";
import type { Scenario } from "../core/scenario/types";
import { loadCalibration, type Calibration } from "../data/calibration";

/** Resultados de la calibración del escenario abierto, si los tiene. */
export function useCalibration(scenario: Scenario | null): Calibration | null {
  const [data, setData] = useState<{ scenario: string; calibration: Calibration | null } | null>(null);
  const id = scenario?.id ?? "";
  useEffect(() => {
    let current = true;
    void loadCalibration(scenario).then((calibration) => current && setData({ scenario: id, calibration }));
    return () => { current = false; };
    // Cambiar un ajuste del escenario no cambia sus aforos.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  return data?.scenario === id ? data.calibration : null;
}
