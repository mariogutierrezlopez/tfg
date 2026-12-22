import { useEffect } from "react";
import { engine } from "../state/engine";
import { useApp } from "../state/store";
import { IconButton } from "./controls";
import { clock } from "./format";
import { LuPause, LuPlay, LuRotateCcw, LuStepForward } from "./icons";

const SPEEDS = [0.5, 1, 2, 4, 8];

export function Playback() {
  const { playing, speed, setPlaying, setSpeed, reset, setTool, select } = useApp();
  useApp((s) => s.tick);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("input, select, textarea, button");
      if (e.key === "Escape") {
        setTool({ kind: "select" });
        if (!typing) select(null);
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === " ") {
        e.preventDefault();
        setPlaying(!engine.playing);
      }
      if (e.key === ".") void engine.step();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [setPlaying, setTool, select]);

  const { world } = engine;
  const crashes = world ? world.events.filter((e) => e.kind === "collision").length / 2 : 0;
  return (
    <div className="playback panel" role="toolbar" aria-label="Reproducción">
      <IconButton label="Reiniciar" onClick={reset}><LuRotateCcw /></IconButton>
      <button type="button" className="play" onClick={() => setPlaying(!playing)} aria-label={playing ? "Pausar" : "Reproducir"} title="Espacio">
        {playing ? <LuPause /> : <LuPlay />}
      </button>
      <IconButton label="Avanzar una décima (tecla punto)" disabled={playing} onClick={() => void engine.step()}><LuStepForward /></IconButton>
      <time>{clock(world?.time ?? 0)}</time>
      <select aria-label="Velocidad de reproducción" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
        {SPEEDS.map((s) => <option key={s} value={s}>{String(s).replace(".", ",")}×</option>)}
      </select>
      <span className="count">{world?.vehicles.length ?? 0} vehículos{crashes > 0 && <b> · {Math.round(crashes)} {Math.round(crashes) === 1 ? "choque" : "choques"}</b>}</span>
    </div>
  );
}
