import { useEffect, useState } from "react";
import type { LngLat } from "../core/geometry/vector";
import { searchPlaces, type Place } from "../data/geocoder";
import { mapRef } from "../map/mapRef";
import { LuMapPin, LuSearch, LuX } from "./icons";
import { IconButton } from "./controls";

export function SearchBox() {
  const [query, setQuery] = useState("");
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [failed, setFailed] = useState(false);
  const text = query.trim();

  useEffect(() => {
    if (text.length < 3) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const near = mapRef.current?.getCenter().toArray() as LngLat | undefined;
        setPlaces(await searchPlaces(text, near ?? null, controller.signal));
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [text]);

  const clear = () => {
    setQuery("");
    setPlaces(null);
  };
  const go = (place: Place) => {
    mapRef.current?.jumpTo({ center: place.center, zoom: 16 });
    clear();
  };
  const open = text.length >= 3 && (places !== null || failed);

  return (
    <form
      className="search" role="search"
      onSubmit={(e) => {
        e.preventDefault();
        if (places?.[0]) go(places[0]);
      }}
    >
      <LuSearch aria-hidden />
      <input
        type="search" value={query} placeholder="Buscar una calle, glorieta o ciudad" aria-label="Buscar un lugar"
        onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === "Escape" && clear()}
      />
      {query && <IconButton label="Borrar búsqueda" onClick={clear}><LuX /></IconButton>}
      {open && (
        <ul className="results">
          {failed && <li className="empty">El buscador no responde. Puedes mover el mapa a mano.</li>}
          {!failed && !places!.length && <li className="empty">Sin resultados para «{text}».</li>}
          {!failed && places!.map((p, i) => (
            <li key={i}>
              <button type="button" onClick={() => go(p)}>
                <LuMapPin aria-hidden />
                <span>{p.name}<small>{p.detail}</small></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
