import { CLASSES } from "../core/scene/classes";
import { RATES, type CameraConfig, type LidarConfig, type Mount, type SensorConfig } from "../core/sensors/config";
import type { SimVehicle } from "../core/simulation/vehicle";
import { configOf, SENSOR_WINDOWS, WINDOW_LABELS } from "../state/sensors";
import { useApp } from "../state/store";
import { Button, Field, Slider, Switch } from "./controls";
import { decimal } from "./format";
import { RecordSensors } from "./RecordSensors";
import { LuBox } from "./icons";

const SIZES = [[320, 180], [480, 270], [640, 360], [960, 540], [1280, 720]];
const CHANNELS = [16, 32, 64, 128];
const STEPS = [0.5, 1, 2];
const degrees = (v: number) => `${v}°`;
const m = (v: number) => `${decimal(v)} m`;

/** Sensores del vehículo elegido: qué se ve y cómo van montados. */
export function SensorPanel({ vehicle }: { vehicle: SimVehicle }) {
  const { sensors, view, setSensors, setSensorConfig, setView } = useApp();
  const config = configOf(sensors, vehicle);
  const change = (patch: Partial<SensorConfig>) => setSensorConfig(vehicle.id, { ...config, ...patch });
  const camera = (patch: Partial<CameraConfig>) => change({ camera: { ...config.camera, ...patch } });
  const lidar = (patch: Partial<LidarConfig>) => change({ lidar: { ...config.lidar, ...patch } });

  return (
    <section>
      <Switch
        label="Sensores virtuales" checked={sensors.on} hint="Cámara, segmentación, profundidad y lidar montados en este vehículo."
        onChange={(on) => {
          setSensors({ on });
          if (on) setView({ mode: "3d" });
        }}
      />
      {sensors.on && view.mode === "2d" && (
        <Button icon={<LuBox aria-hidden />} onClick={() => setView({ mode: "3d" })}>Ver los sensores en 3D</Button>
      )}
      {sensors.on && (
        <>
          <div className="checks">
            {SENSOR_WINDOWS.map((w) => (
              <Check key={w} label={WINDOW_LABELS[w]} checked={sensors.windows[w]} onChange={(on) => setSensors({ windows: { ...sensors.windows, [w]: on } })} />
            ))}
            <Check label="Cajas" checked={sensors.boxes} onChange={(boxes) => setSensors({ boxes })} />
            <Check label="Puntos en la calle" checked={sensors.cloud} onChange={(cloud) => setSensors({ cloud })} />
          </div>
          <Field label="Capturas por segundo simulado">
            {(id) => (
              <select id={id} value={config.rate} onChange={(e) => change({ rate: Number(e.target.value) as SensorConfig["rate"] })}>
                {RATES.map((r) => <option key={r}>{r}</option>)}
              </select>
            )}
          </Field>
          <details>
            <summary>Ajustes de la cámara</summary>
            <div className="stack">
              <Field label="Resolución">
                {(id) => (
                  <select
                    id={id} value={config.camera.width}
                    onChange={(e) => {
                      const [width, height] = SIZES.find(([w]) => w === Number(e.target.value))!;
                      camera({ width, height });
                    }}
                  >
                    {SIZES.map(([w, h]) => <option key={w} value={w}>{w} × {h}</option>)}
                  </select>
                )}
              </Field>
              <Slider label="Campo de visión" value={config.camera.fov} min={30} max={130} step={5} format={degrees} onChange={(fov) => camera({ fov })} />
              <Slider label="Alcance de la profundidad y las cajas" value={config.camera.range} min={20} max={500} step={10} format={(v) => `${v} m`} onChange={(range) => camera({ range })} />
              <MountFields vehicle={vehicle} mount={config.camera.mount} onChange={(mount) => camera({ mount })} />
            </div>
          </details>
          <details>
            <summary>Ajustes del lidar</summary>
            <div className="stack">
              <div className="columns two">
                <Field label="Canales">
                  {(id) => (
                    <select id={id} value={config.lidar.channels} onChange={(e) => lidar({ channels: Number(e.target.value) })}>
                      {CHANNELS.map((c) => <option key={c}>{c}</option>)}
                    </select>
                  )}
                </Field>
                <Field label="Un rayo cada">
                  {(id) => (
                    <select id={id} value={config.lidar.resolution} onChange={(e) => lidar({ resolution: Number(e.target.value) })}>
                      {STEPS.map((s) => <option key={s} value={s}>{String(s).replace(".", ",")}°</option>)}
                    </select>
                  )}
                </Field>
              </div>
              <Slider label="Alcance" value={config.lidar.range} min={20} max={200} step={10} format={(v) => `${v} m`} onChange={(range) => lidar({ range })} />
              <Slider
                label="Ruido de la distancia" value={config.lidar.noise} min={0} max={0.1} step={0.01}
                format={(v) => (v ? `${Math.round(v * 100)} cm` : "Ninguno")} onChange={(noise) => lidar({ noise })}
              />
              <MountFields vehicle={vehicle} mount={config.lidar.mount} onChange={(mount) => lidar({ mount })} />
            </div>
          </details>
          <RecordSensors vehicle={vehicle} />
          <details>
            <summary>Colores de la segmentación</summary>
            <ul className="legend">
              {CLASSES.map((c) => <li key={c.id}><i className="swatch" style={{ background: c.color }} />{c.label}</li>)}
            </ul>
          </details>
        </>
      )}
    </section>
  );
}

function MountFields({ vehicle, mount, onChange }: { vehicle: SimVehicle; mount: Mount; onChange: (m: Mount) => void }) {
  const set = (patch: Partial<Mount>) => onChange({ ...mount, ...patch });
  const [l, w] = [vehicle.model.length, vehicle.model.width].map((v) => Math.ceil(v * 5) / 10 + 0.3);
  return (
    <>
      <Slider label="Adelante" value={mount.x} min={-l} max={l} step={0.1} format={m} onChange={(x) => set({ x })} />
      <Slider label="A la izquierda" value={mount.y} min={-w} max={w} step={0.1} format={m} onChange={(y) => set({ y })} />
      <Slider label="Altura" value={mount.z} min={0.3} max={3.5} step={0.1} format={m} onChange={(z) => set({ z })} />
      <Slider label="Giro a la izquierda" value={mount.yaw} min={-180} max={180} step={5} format={degrees} onChange={(yaw) => set({ yaw })} />
      <Slider label="Inclinación hacia arriba" value={mount.pitch} min={-45} max={45} step={1} format={degrees} onChange={(pitch) => set({ pitch })} />
    </>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />{label}</label>;
}
