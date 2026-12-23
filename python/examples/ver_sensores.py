"""Lee una grabación de sensores y dibuja las cajas sobre una imagen.

    pip install numpy pillow
    python ver_sensores.py sensores-goya-v1.zip
    python ver_sensores.py sensores-goya-v1.zip --fotograma 12 --salida fotograma.png

El resultado tiene cuatro cuadros: imagen con cajas, segmentación, profundidad y
puntos del lidar proyectados sobre la imagen. El formato se explica en
`docs/formatos.md`.
"""

import argparse
import io
import json
import zipfile

import numpy as np
from PIL import Image, ImageDraw

#: Suelo, edificios y vegetación; lo demás, en naranja.
COLORES_LIDAR = {0: "#4f8fe0", 3: "#a9bacb", 9: "#5fcf6a"}


class Grabacion:
    def __init__(self, ruta):
        self.zip = zipfile.ZipFile(ruta)
        self.info = self.json("dataset.json")
        if self.info["format"] != "tfg-sim/sensors@1":
            raise ValueError(f"Formato desconocido: {self.info['format']}")
        coco = self.json("annotations.json")
        self.clases = {c["id"]: c for c in self.info["classes"]}
        self.cajas = {i["id"]: [] for i in coco["images"]}
        for a in coco["annotations"]:
            self.cajas[a["image_id"]].append(a)

    def __len__(self):
        return self.info["frames"]

    def json(self, nombre):
        return json.loads(self.zip.read(nombre))

    def imagen(self, nombre):
        return Image.open(io.BytesIO(self.zip.read(nombre)))

    def fotograma(self, i):
        """Pose, cámara y ficheros de un fotograma, con sus cajas."""
        datos = self.json(f"frames/{i:06d}.json")
        datos["cajas"] = self.cajas[i + 1]
        return datos

    def lidar(self, nombre):
        """Puntos (N, 3) en los ejes del sensor y clase de cada uno."""
        contenido = self.zip.read(nombre)
        cabecera, cuerpo = contenido.split(b"DATA binary\n", 1)
        n = int(cabecera.split(b"POINTS ")[1].split()[0])
        tabla = np.frombuffer(cuerpo, [("xyz", "<f4", 3), ("clase", "u1")], count=n)
        return tabla["xyz"].astype(float), tabla["clase"]


def proyectar(puntos, fotograma):
    """Píxel (u, v) y profundidad de puntos del lidar en la cámara."""
    camara = fotograma["camera"]
    mundo = np.c_[puntos, np.ones(len(puntos))] @ np.array(fotograma["lidar"]["lidar_to_world"]).T
    x, y, z = ((mundo @ np.array(camara["world_to_camera"]).T)[:, :3]).T
    (fx, _, cx), (_, fy, cy), _ = camara["intrinsics"]
    with np.errstate(divide="ignore", invalid="ignore"):
        return fx * x / z + cx, fy * y / z + cy, z


def con_cajas(grabacion, fotograma):
    imagen = grabacion.imagen(fotograma["files"]["rgb"]).convert("RGB")
    dibujo = ImageDraw.Draw(imagen)
    # De lejos a cerca, para que lo próximo quede encima.
    for caja in sorted(fotograma["cajas"], key=lambda c: -c["distance"]):
        x, y, w, h = caja["bbox"]
        dibujo.rectangle([x, y, x + w, y + h], outline="#ffcc00", width=2)
        if max(w, h) >= 18:
            texto = f"{grabacion.clases[caja['category_id']]['name']} {caja['distance']:.0f} m"
            arriba = max(0, y - 11)
            dibujo.rectangle(dibujo.textbbox((x, arriba), texto), fill="#ffcc00")
            dibujo.text((x, arriba), texto, fill="black")
    return imagen


def profundidad(grabacion, fotograma):
    metros = np.asarray(grabacion.imagen(fotograma["files"]["depth"])).astype(float) / 100
    alcance = grabacion.info["sensors"]["camera"]["range"]
    gris = np.where(metros > 0, 255 - 225 * np.sqrt(np.minimum(metros / alcance, 1)), 0)
    return Image.fromarray(gris.astype(np.uint8)).convert("RGB")


def con_lidar(grabacion, fotograma):
    imagen = grabacion.imagen(fotograma["files"]["rgb"]).convert("L").convert("RGB")
    dibujo = ImageDraw.Draw(imagen)
    puntos, clases = grabacion.lidar(fotograma["files"]["lidar"])
    u, v, z = proyectar(puntos, fotograma)
    for i in np.flatnonzero((z > 0.1) & (u >= 0) & (u < imagen.width) & (v >= 0) & (v < imagen.height)):
        color = COLORES_LIDAR.get(clases[i], "#ffae1a")
        dibujo.rectangle([u[i] - 1, v[i] - 1, u[i], v[i]], fill=color)
    return imagen


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("zip")
    p.add_argument("--fotograma", type=int, default=0)
    p.add_argument("--salida", default="fotograma.png")
    args = p.parse_args()

    grabacion = Grabacion(args.zip)
    if not 0 <= args.fotograma < len(grabacion):
        p.error(f"--fotograma debe estar entre 0 y {len(grabacion) - 1}")
    f = grabacion.fotograma(args.fotograma)
    puntos, _ = grabacion.lidar(f["files"]["lidar"])
    coche = f["vehicle"]
    print(f"{len(grabacion)} fotogramas a {grabacion.info['rate']} por segundo. Vehículo {coche['id']} ({coche['type']}).")
    print(f"Fotograma {args.fotograma}: t = {f['time']} s, {coche['speed'] * 3.6:.0f} km/h, {len(puntos)} puntos de lidar, {len(f['cajas'])} cajas.")
    for c in f["cajas"][:8]:
        print(f"  {grabacion.clases[c['category_id']]['name']:<14} {c['distance']:6.1f} m  visible al {c['visibility']:.0%}")
    if not grabacion.info["images"]:
        print("Esta grabación no tiene imágenes: se hizo sin navegador.")
        return

    cuadros = [
        con_cajas(grabacion, f), grabacion.imagen(f["files"]["segmentation"]).convert("RGB"),
        profundidad(grabacion, f), con_lidar(grabacion, f),
    ]
    ancho, alto = cuadros[0].size
    hoja = Image.new("RGB", (ancho * 2, alto * 2))
    for i, cuadro in enumerate(cuadros):
        hoja.paste(cuadro, (i % 2 * ancho, i // 2 * alto))
    hoja.save(args.salida)
    print(f"Guardado en {args.salida}")


if __name__ == "__main__":
    main()
