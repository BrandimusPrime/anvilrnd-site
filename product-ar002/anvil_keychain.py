#!/usr/bin/env python3
"""Mini anvil keychain (~53 mm) with raised "ANVIL R&D" text and a ring lug. Prints flat, no supports.
Writes anvil-keychain.stl and anvil-keychain-preview.png next to this script."""
import pathlib, numpy as np, trimesh
from shapely.geometry import Polygon, Point
from shapely.ops import unary_union
from shapely import affinity
from matplotlib.textpath import TextPath
from matplotlib.font_manager import FontProperties
HERE = pathlib.Path(__file__).parent
T, EMB = 6.0, 0.8   # body thickness, text height (mm)

# Side profile of an anvil (x = length, y = height), mm.
prof = Polygon([(-14, 0), (14, 0), (14, 3), (9, 6), (7, 13), (11, 18), (23, 18), (23, 27),
                (-12, 27), (-23, 25.2), (-24, 24.4), (-12, 19.5), (-7, 13), (-9, 6), (-14, 3)])
lug = Point(27, 22.5).buffer(4.5, 64).union(Polygon([(22, 19.5), (27, 18), (27, 27), (22, 25.5)]))
hole = Point(27.5, 22.5).buffer(2.3, 64)
body2d = unary_union([prof, lug]).difference(hole).buffer(0.6, 32).buffer(-0.6, 32)   # soften corners
body = trimesh.creation.extrude_polygon(body2d, T)

# Text -> shapely (even-odd fill so A/R/D keep their holes)
def text_poly(s, size):
    tp = TextPath((0, 0), s, size=size, prop=FontProperties(family="DejaVu Sans", weight="bold"))
    out = Polygon()
    for ring in tp.to_polygons():
        if len(ring) >= 3:
            out = out.symmetric_difference(Polygon(ring).buffer(0))
    return out
txt = text_poly("ANVIL R&D", 4.6)
minx, miny, maxx, maxy = txt.bounds
txt = affinity.translate(txt, -(minx + maxx) / 2 + 4.0, -(miny + maxy) / 2 + 22.6)   # centered on the anvil face block
assert prof.buffer(-0.4).contains(txt), "text must sit inside the body"
parts = list(getattr(txt, "geoms", [txt]))
texts = [trimesh.creation.extrude_polygon(g, EMB + 0.2) for g in parts if g.area > 0.01]
for t in texts: t.apply_translation([0, 0, T - 0.2])
mesh = trimesh.boolean.union([body] + texts, engine="manifold")
mesh.apply_translation(-mesh.bounds[0])   # sit on the bed at origin
assert mesh.is_watertight and mesh.is_volume, "mesh must be watertight"
out = HERE / "anvil-keychain.stl"; mesh.export(out)
ext = mesh.extents
print(f"wrote {out} {out.stat().st_size} bytes, {len(mesh.faces)} faces, extents {ext[0]:.1f} x {ext[1]:.1f} x {ext[2]:.1f} mm, "
      f"volume {mesh.volume/1000:.2f} cm3 (~{mesh.volume/1000*1.27:.1f} g PETG solid), watertight={mesh.is_watertight}")

# Preview render (matplotlib, flat-shaded, terminal-theme colors)
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
from mpl_toolkits.mplot3d.art3d import Poly3DCollection
fig = plt.figure(figsize=(8, 5), dpi=150, facecolor="#06080b"); ax = fig.add_subplot(111, projection="3d", facecolor="#06080b")
tri = mesh.vertices[mesh.faces]; n = mesh.face_normals
light = np.array([0.35, -0.55, 0.75]); light /= np.linalg.norm(light)
shade = np.clip(n @ light, 0, 1) * 0.75 + 0.25
top = mesh.triangles_center[:, 2] > T + 0.05
base = np.array([1.0, 0.71, 0.28]); hi = np.array([0.25, 0.88, 1.0])
cols = np.where(top[:, None], hi, base) * shade[:, None]
ax.add_collection3d(Poly3DCollection(tri, facecolors=np.clip(cols, 0, 1), edgecolors=np.clip(cols, 0, 1), linewidths=0.2))
c = mesh.bounds.mean(axis=0); r = mesh.extents.max() / 2 * 0.62
ax.set_xlim(c[0] - r, c[0] + r); ax.set_ylim(c[1] - r, c[1] + r); ax.set_zlim(c[2] - r, c[2] + r)
ax.view_init(elev=58, azim=-90); ax.set_box_aspect((1, 1, 1)); ax.axis("off")
fig.text(0.03, 0.05, f"anvil-keychain.stl  |  {ext[0]:.0f} x {ext[1]:.0f} x {ext[2]:.1f} mm  |  watertight", color="#8796a5", family="DejaVu Sans Mono", fontsize=9)
fig.text(0.03, 0.92, "ANVIL R&D // mini anvil keychain", color="#ffb547", family="DejaVu Sans Mono", fontsize=12, weight="bold")
png = HERE / "anvil-keychain-preview.png"
fig.savefig(png, facecolor="#06080b", bbox_inches="tight", pad_inches=0.15); print("wrote", png)
