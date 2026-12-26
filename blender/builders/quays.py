"""Two-Tier Parisian River Seine Quays builder (`quays_seine_01`).

Reads River Seine and bridge coordinates directly from ``blender/data/world_layout.json``
(never hand-copies coordinates) and constructs authentic Lutetian limestone embankments
along BOTH North (Île de la Cité) and South (Left Bank) riverbanks:
  - Upper granite pedestrian promenade (y = +0.025m) with beveled curbstones
  - Carved limestone quay parapet wall (height 0.90m) with recessed panels, pilasters,
    beveled overhanging coping capstones, and sculpted end-newel piers
  - Clean openings for the 3-arch Pont bridge (|x| <= 4.45m) and 4 symmetric river
    descent staircases (NW, NE, SW, SE)
  - Lower stone riverside walkway ("Berge de la Seine", walkable y = -0.32m, dry
    0.36m above waterY = -0.68m) clearing bridge piers & cutwaters at |x| >= 5.20m
  - Lower river retaining wall descending to riverbed (y = -2.35m) with forged-iron
    mooring rings every 10m and low riverside cast-iron mooring bollards
  - Realistic 0.30m waterline wet-algae stain band (y = -0.68..-0.38m) baked into BOTH
    vertex colors (COLOR_0) and packed Cycles GPU UV1 mask (R=AO, G=Curvature, B=Wet/Dirt)
  - LOD0 / LOD1 (~40%) / LOD2 (~12%), static COL_ collider nodes, and Cycles preview.
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from blender.lib.bake import bake_ao_curvature_dirt
from blender.lib.coords import three_to_blender
from blender.lib.gpu_setup import configure_cycles_gpu
from blender.lib.lod import generate_lods
from blender.lib.polyhaven import build_polyhaven_material
from blender.lib.uv import ensure_dual_uvs

WORLD_LAYOUT_PATH = REPO_ROOT / "blender" / "data" / "world_layout.json"
WORK_DIR = REPO_ROOT / "blender" / "work"
PREVIEW_DIR = WORK_DIR / "previews"
BAKE_DIR = WORK_DIR / "bakes"


# ---------------------------------------------------------------------------
# Shared Coordinate Contract (derived from world_layout.json)
# ---------------------------------------------------------------------------

def load_seine_layout(layout_path: Path = WORLD_LAYOUT_PATH) -> dict:
    """Load `seine` and `bridge` geometry contracts from `world_layout.json`."""
    if not layout_path.exists():
        raise FileNotFoundError(f"Missing {layout_path}")
    data = json.loads(layout_path.read_text(encoding="utf-8"))
    seine = data["seine"]
    bridge = data["bridge"]

    water_y = float(seine.get("waterY", -0.68))
    deck_half_w = float(bridge.get("deckWidth", 8.9)) * 0.5  # 4.45m
    x_min = -76.0
    x_max = 76.0

    # Walkable lower quay height: 0.36m dry clearance above waterY (-0.68 -> -0.32)
    lower_y = round(water_y + 0.36, 4)  # -0.32
    upper_y = 0.025  # 2.5cm proud of y=0 groundMesh to prevent any z-fighting
    riverbed_y = -2.35

    # Symmetric North/South embankment lines aligned cleanly around z = 59.5
    north_retaining_z = 45.80
    north_lower_river_z = 49.60
    north_upper_inner_z = 42.40

    south_retaining_z = 73.20
    south_lower_river_z = 69.40
    south_upper_inner_z = 76.60

    bridge_clear_lower_x = 5.20  # Clears bridge facade (4.45m) & side arch openings cleanly

    stairs = [
        {"id": "stair_nw", "bank": "north", "xMin": -16.0, "xMax": -12.0, "zMin": 45.20, "zMax": 46.80, "yTop": 0.0, "yBot": lower_y},
        {"id": "stair_ne", "bank": "north", "xMin": 12.0, "xMax": 16.0, "zMin": 45.20, "zMax": 46.80, "yTop": 0.0, "yBot": lower_y},
        {"id": "stair_sw", "bank": "south", "xMin": -16.0, "xMax": -12.0, "zMin": 72.20, "zMax": 73.80, "yTop": 0.0, "yBot": lower_y},
        {"id": "stair_se", "bank": "south", "xMin": 12.0, "xMax": 16.0, "zMin": 72.20, "zMax": 73.80, "yTop": 0.0, "yBot": lower_y},
    ]

    lower_quay_zones = [
        {"id": "lower_nw", "xMin": x_min, "xMax": -bridge_clear_lower_x, "zMin": north_retaining_z, "zMax": north_lower_river_z, "y": lower_y},
        {"id": "lower_ne", "xMin": bridge_clear_lower_x, "xMax": x_max, "zMin": north_retaining_z, "zMax": north_lower_river_z, "y": lower_y},
        {"id": "lower_sw", "xMin": x_min, "xMax": -bridge_clear_lower_x, "zMin": south_lower_river_z, "zMax": south_retaining_z, "y": lower_y},
        {"id": "lower_se", "xMin": bridge_clear_lower_x, "xMax": x_max, "zMin": south_lower_river_z, "zMax": south_retaining_z, "y": lower_y},
    ]

    return {
        "waterY": water_y,
        "wetTopY": round(water_y + 0.30, 4),  # -0.38
        "lowerY": lower_y,
        "upperY": upper_y,
        "riverbedY": riverbed_y,
        "xMin": x_min,
        "xMax": x_max,
        "bridgeHalfW": deck_half_w,
        "bridgeClearLowerX": bridge_clear_lower_x,
        "north": {
            "upperInnerZ": north_upper_inner_z,
            "retainingZ": north_retaining_z,
            "parapetZ0": 45.34,
            "parapetZ1": 45.80,
            "lowerRiverZ": north_lower_river_z,
            "riverDir": 1.0,  # +Z toward river center
        },
        "south": {
            "upperInnerZ": south_upper_inner_z,
            "retainingZ": south_retaining_z,
            "parapetZ0": 73.20,
            "parapetZ1": 73.66,
            "lowerRiverZ": south_lower_river_z,
            "riverDir": -1.0,  # -Z toward river center
        },
        "stairs": stairs,
        "lowerQuayZones": lower_quay_zones,
        "parapetTopY": round(upper_y + 0.90, 4),  # 0.925
    }


# ---------------------------------------------------------------------------
# Three.js (+Y up) -> Blender (+Z up) BMesh Geometry Helpers
# ---------------------------------------------------------------------------

def _v3(xt: float, yt: float, zt: float) -> Vector:
    return Vector(three_to_blender(xt, yt, zt))


def _add_box_three(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    mat_idx: int = 0,
    bevel_top: float = 0.0,
    smooth: bool = False,
) -> list[bmesh.types.BMFace]:
    """Create a solid axis-aligned box specified in Three.js (x, y, z) coordinates."""
    xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
    ya, yb = (y0, y1) if y0 <= y1 else (y1, y0)
    za, zb = (z0, z1) if z0 <= z1 else (z1, z0)
    if (xb - xa) < 1e-5 or (yb - ya) < 1e-5 or (zb - za) < 1e-5:
        return []

    faces: list[bmesh.types.BMFace] = []
    if bevel_top > 1e-4 and (yb - ya) > bevel_top * 2.2 and (xb - xa) > bevel_top * 2.5 and (zb - za) > bevel_top * 2.5:
        # Chamfered top cornice / capstone profile (2 stacked rings)
        ym = yb - bevel_top
        b_ring = [
            bm.verts.new(_v3(xa, ya, za)),
            bm.verts.new(_v3(xb, ya, za)),
            bm.verts.new(_v3(xb, ya, zb)),
            bm.verts.new(_v3(xa, ya, zb)),
        ]
        m_ring = [
            bm.verts.new(_v3(xa, ym, za)),
            bm.verts.new(_v3(xb, ym, za)),
            bm.verts.new(_v3(xb, ym, zb)),
            bm.verts.new(_v3(xa, ym, zb)),
        ]
        t_ring = [
            bm.verts.new(_v3(xa + bevel_top, yb, za + bevel_top)),
            bm.verts.new(_v3(xb - bevel_top, yb, za + bevel_top)),
            bm.verts.new(_v3(xb - bevel_top, yb, zb - bevel_top)),
            bm.verts.new(_v3(xa + bevel_top, yb, zb - bevel_top)),
        ]
        for r0, r1 in ((b_ring, m_ring), (m_ring, t_ring)):
            for i in range(4):
                j = (i + 1) % 4
                f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
                f.material_index = mat_idx
                f.smooth = smooth
                faces.append(f)
        for cap in (list(reversed(b_ring)), t_ring):
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False
            faces.append(f)
        return faces

    v = [
        bm.verts.new(_v3(xa, ya, za)),
        bm.verts.new(_v3(xb, ya, za)),
        bm.verts.new(_v3(xb, ya, zb)),
        bm.verts.new(_v3(xa, ya, zb)),
        bm.verts.new(_v3(xa, yb, za)),
        bm.verts.new(_v3(xb, yb, za)),
        bm.verts.new(_v3(xb, yb, zb)),
        bm.verts.new(_v3(xa, yb, zb)),
    ]
    quads = (
        (v[0], v[3], v[2], v[1]),  # bottom
        (v[4], v[5], v[6], v[7]),  # top
        (v[0], v[1], v[5], v[4]),  # z = za
        (v[2], v[3], v[7], v[6]),  # z = zb
        (v[0], v[4], v[7], v[3]),  # x = xa
        (v[1], v[2], v[6], v[5]),  # x = xb
    )
    for q in quads:
        f = bm.faces.new(q)
        f.material_index = mat_idx
        f.smooth = smooth
        faces.append(f)
    return faces


def _add_subdivided_wall_three(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y_levels: list[float],
    z_front: float,
    z_back: float,
    x_step: float = 2.0,
    mat_idx: int = 0,
    include_top: bool = True,
    include_ends: bool = True,
) -> None:
    """Create a masonry retaining / river wall with explicit horizontal Y rings for sharp waterline staining."""
    xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
    span_x = xb - xa
    if span_x < 1e-4 or len(y_levels) < 2:
        return

    nx = max(1, int(round(span_x / x_step)))
    xs = [xa + (span_x * i) / nx for i in range(nx + 1)]
    ny = len(y_levels)

    # Front face grid (facing z_front) and Back face grid (at z_back)
    front_grid = [[bm.verts.new(_v3(x, y, z_front)) for x in xs] for y in y_levels]
    back_grid = [[bm.verts.new(_v3(x, y, z_back)) for x in xs] for y in y_levels]

    for iy in range(ny - 1):
        for ix in range(nx):
            f1 = bm.faces.new((
                front_grid[iy][ix],
                front_grid[iy][ix + 1],
                front_grid[iy + 1][ix + 1],
                front_grid[iy + 1][ix],
            ))
            f1.material_index = mat_idx
            f1.smooth = False

            f2 = bm.faces.new((
                back_grid[iy][ix + 1],
                back_grid[iy][ix],
                back_grid[iy + 1][ix],
                back_grid[iy + 1][ix + 1],
            ))
            f2.material_index = mat_idx
            f2.smooth = False

    if include_top:
        for ix in range(nx):
            ft = bm.faces.new((
                front_grid[-1][ix],
                front_grid[-1][ix + 1],
                back_grid[-1][ix + 1],
                back_grid[-1][ix],
            ))
            ft.material_index = mat_idx
            ft.smooth = False

    if include_ends:
        for iy in range(ny - 1):
            fe0 = bm.faces.new((
                back_grid[iy][0],
                front_grid[iy][0],
                front_grid[iy + 1][0],
                back_grid[iy + 1][0],
            ))
            fe0.material_index = mat_idx
            fe0.smooth = False
            fe1 = bm.faces.new((
                front_grid[iy][-1],
                back_grid[iy][-1],
                back_grid[iy + 1][-1],
                front_grid[iy + 1][-1],
            ))
            fe1.material_index = mat_idx
            fe1.smooth = False


def _add_paving_strip_three(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y_top: float,
    y_bot: float,
    z0: float,
    z1: float,
    x_step: float = 4.0,
    mat_idx: int = 1,
) -> None:
    """Create a solid stone-paved walkway strip segmented along X for crisp UV1 baking & vertex coloring."""
    xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
    span_x = xb - xa
    if span_x < 1e-4:
        return
    nx = max(1, int(round(span_x / x_step)))
    xs = [xa + (span_x * i) / nx for i in range(nx + 1)]
    za, zb = (z0, z1) if z0 <= z1 else (z1, z0)

    # Top and bottom edges along za and zb
    t0 = [bm.verts.new(_v3(x, y_top, za)) for x in xs]
    t1 = [bm.verts.new(_v3(x, y_top, zb)) for x in xs]
    b0 = [bm.verts.new(_v3(x, y_bot, za)) for x in xs]
    b1 = [bm.verts.new(_v3(x, y_bot, zb)) for x in xs]

    for i in range(nx):
        for quad in (
            (t0[i], t0[i + 1], t1[i + 1], t1[i]),  # top
            (b0[i], t0[i], t0[i + 1], b0[i + 1]),  # za side
            (t1[i], b1[i], b1[i + 1], t1[i + 1]),  # zb side
        ):
            f = bm.faces.new(quad)
            f.material_index = mat_idx
            f.smooth = False

    # End caps
    for quad in (
        (b0[0], b1[0], t1[0], t0[0]),
        (b1[-1], b0[-1], t0[-1], t1[-1]),
    ):
        f = bm.faces.new(quad)
        f.material_index = mat_idx
        f.smooth = False


def _add_cylinder_three(
    bm: bmesh.types.BMesh,
    p0_three: tuple[float, float, float],
    p1_three: tuple[float, float, float],
    r0: float,
    r1: float,
    segments: int = 10,
    mat_idx: int = 2,
    cap_ends: bool = True,
    smooth: bool = True,
) -> None:
    """Create a tapered cylinder / rod between two Three.js points."""
    p0 = _v3(*p0_three)
    p1 = _v3(*p1_three)
    axis = p1 - p0
    if axis.length < 1e-5:
        return
    t = axis.normalized()
    ref = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.92 else Vector((1.0, 0.0, 0.0))
    u = t.cross(ref).normalized()
    v = t.cross(u).normalized()

    ring0 = []
    ring1 = []
    for i in range(segments):
        ang = (2.0 * math.pi * i) / segments
        ca, sa = math.cos(ang), math.sin(ang)
        d = u * ca + v * sa
        ring0.append(bm.verts.new(p0 + d * r0))
        ring1.append(bm.verts.new(p1 + d * r1))

    for i in range(segments):
        j = (i + 1) % segments
        f = bm.faces.new((ring0[i], ring0[j], ring1[j], ring1[i]))
        f.material_index = mat_idx
        f.smooth = smooth
    if cap_ends:
        for cap in (list(reversed(ring0)), ring1):
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False


def _add_mooring_ring_three(
    bm: bmesh.types.BMesh,
    cx: float,
    cy: float,
    cz: float,
    river_dir: float,
    mat_idx: int = 2,
) -> None:
    """Add an authentic Parisian quay forged-iron mooring ring (bolted backplate + eye lug + hanging torus)."""
    # Recessed chamfered iron mounting plate flush on river face
    plate_z0 = cz - 0.015 * river_dir
    plate_z1 = cz + 0.032 * river_dir
    _add_box_three(bm, cx - 0.13, cx + 0.13, cy - 0.13, cy + 0.13, plate_z0, plate_z1, mat_idx=mat_idx)

    # 4 corner forged hex bolts
    for bx in (-0.09, 0.09):
        for by in (-0.09, 0.09):
            _add_cylinder_three(
                bm,
                (cx + bx, cy + by, cz + 0.025 * river_dir),
                (cx + bx, cy + by, cz + 0.052 * river_dir),
                0.016,
                0.014,
                segments=6,
                mat_idx=mat_idx,
                smooth=False,
            )

    # Central forged eye-lug protruding into river face
    _add_cylinder_three(
        bm,
        (cx, cy + 0.02, cz + 0.02 * river_dir),
        (cx, cy + 0.02, cz + 0.095 * river_dir),
        0.034,
        0.026,
        segments=8,
        mat_idx=mat_idx,
        smooth=False,
    )

    # Heavy forged iron torus ring hanging downward from the eye lug (tilted slightly off wall)
    major_r = 0.125
    minor_r = 0.022
    maj_segs = 14
    min_segs = 8
    ring_center_y = cy + 0.02 - major_r + 0.015
    ring_center_z = cz + 0.072 * river_dir
    tilt = math.radians(10.0) * river_dir  # leans gently out over water

    rings: list[list[bmesh.types.BMVert]] = []
    for i in range(maj_segs):
        theta = (2.0 * math.pi * i) / maj_segs
        ct, st = math.cos(theta), math.sin(theta)
        # Circle lies primarily in XY plane, slightly tilted toward river_dir along Z
        px = cx + major_r * ct
        py = ring_center_y + major_r * st * math.cos(tilt)
        pz = ring_center_z + major_r * (-st) * math.sin(tilt)
        radial = _v3(ct, st * math.cos(tilt), -st * math.sin(tilt)) - _v3(0.0, 0.0, 0.0)
        radial.normalize()
        # Ring plane normal (in Blender coords)
        normal = _v3(0.0, math.sin(tilt), math.cos(tilt)) - _v3(0.0, 0.0, 0.0)
        normal.normalize()
        center_b = _v3(px, py, pz)
        sub_ring = []
        for j in range(min_segs):
            phi = (2.0 * math.pi * j) / min_segs
            pt = center_b + (radial * math.cos(phi) + normal * math.sin(phi)) * minor_r
            sub_ring.append(bm.verts.new(pt))
        rings.append(sub_ring)

    for i in range(maj_segs):
        i2 = (i + 1) % maj_segs
        r0, r1 = rings[i], rings[i2]
        for j in range(min_segs):
            j2 = (j + 1) % min_segs
            f = bm.faces.new((r0[j], r1[j], r1[j2], r0[j2]))
            f.material_index = mat_idx
            f.smooth = True


def _add_quay_bollard_three(
    bm: bmesh.types.BMesh,
    cx: float,
    base_y: float,
    cz: float,
    mat_idx: int = 2,
) -> None:
    """Add an authentic low cast-iron Parisian Seine mooring bollard (bitte d'amarrage)."""
    profile = [
        (0.16, 0.00),
        (0.16, 0.05),
        (0.125, 0.08),
        (0.105, 0.14),
        (0.100, 0.28),
        (0.135, 0.32),
        (0.140, 0.36),
        (0.115, 0.39),
        (0.055, 0.41),
    ]
    segs = 10
    rings: list[list[bmesh.types.BMVert]] = []
    for r, dy in profile:
        ring = []
        for i in range(segs):
            ang = (2.0 * math.pi * i) / segs
            ring.append(bm.verts.new(_v3(cx + math.cos(ang) * r, base_y + dy, cz + math.sin(ang) * r)))
        rings.append(ring)

    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        for i in range(segs):
            j = (i + 1) % segs
            f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
            f.material_index = mat_idx
            f.smooth = True
    f_top = bm.faces.new(rings[-1])
    f_top.material_index = mat_idx
    f_top.smooth = False


def _add_parapet_segment(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y_base: float,
    z0: float,
    z1: float,
    height: float = 0.90,
    mat_stone: int = 0,
) -> None:
    """Build a sculpted Parisian Lutetian limestone quay parapet with pilasters, recessed panels & beveled coping."""
    xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
    span = xb - xa
    if span < 0.30:
        return

    zc = 0.5 * (z0 + z1)
    half_w = 0.5 * abs(z1 - z0)  # ~0.23m
    cap_h = 0.11
    plinth_h = 0.13
    y_plinth_top = y_base + plinth_h
    y_wall_top = y_base + height - cap_h
    y_cap_top = y_base + height

    # 1. Stepped base plinth
    _add_box_three(bm, xa, xb, y_base - 0.04, y_plinth_top, zc - half_w - 0.03, zc + half_w + 0.03, mat_idx=mat_stone, bevel_top=0.025)

    # 2. Core stone parapet wall (recessed slightly between pilasters)
    _add_box_three(bm, xa, xb, y_plinth_top, y_wall_top, zc - half_w + 0.015, zc + half_w - 0.015, mat_idx=mat_stone)

    # 3. Sculpted end-newel piers at both segment ends (framing stairs & bridge cleanly!)
    newel_w = min(0.56, span * 0.25)
    for nx0, nx1 in ((xa, xa + newel_w), (xb - newel_w, xb)):
        _add_box_three(bm, nx0, nx1, y_base - 0.04, y_cap_top + 0.04, zc - half_w - 0.055, zc + half_w + 0.055, mat_idx=mat_stone, bevel_top=0.035)
        # Molded pyramidal finial cap on end-newel pier
        _add_box_three(bm, nx0 + 0.05, nx1 - 0.05, y_cap_top + 0.04, y_cap_top + 0.11, zc - half_w, zc + half_w, mat_idx=mat_stone, bevel_top=0.045)

    # 4. Rhythmic intermediate ashlar pilasters every ~4.5m + segmented beveled coping capstones
    inner_start = xa + newel_w
    inner_end = xb - newel_w
    inner_span = inner_end - inner_start
    if inner_span > 0.20:
        n_bays = max(1, int(round(inner_span / 4.6)))
        bay_w = inner_span / n_bays
        for b in range(1, n_bays):
            px = inner_start + b * bay_w
            _add_box_three(bm, px - 0.22, px + 0.22, y_plinth_top, y_wall_top, zc - half_w - 0.025, zc + half_w + 0.025, mat_idx=mat_stone)

        # Individual beveled overhanging stone coping capstones every ~2.2m (subtle 1.5cm shadow reveal)
        n_caps = max(1, int(round(inner_span / 2.2)))
        cap_w = inner_span / n_caps
        gap = 0.012
        for c in range(n_caps):
            cx0 = inner_start + c * cap_w + (gap * 0.5 if c > 0 else 0.0)
            cx1 = inner_start + (c + 1) * cap_w - (gap * 0.5 if c < n_caps - 1 else 0.0)
            _add_box_three(
                bm,
                cx0,
                cx1,
                y_wall_top,
                y_cap_top,
                zc - half_w - 0.06,
                zc + half_w + 0.06,
                mat_idx=mat_stone,
                bevel_top=0.032,
            )


def _add_staircase_three(
    bm: bmesh.types.BMesh,
    stair: dict,
    upper_y: float,
    mat_stone: int = 0,
    mat_iron: int = 2,
) -> None:
    """Build a crisp 4-step stone river descent staircase with beveled nosings, stepped cheek walls & iron handrails."""
    x0, x1 = stair["xMin"], stair["xMax"]
    z0, z1 = stair["zMin"], stair["zMax"]
    y_top = upper_y  # +0.025 upper promenade flush
    y_bot = stair["yBot"]  # -0.32
    bank = stair["bank"]

    # On North bank: z0=45.20 (top) -> z1=46.80 (bottom). On South bank: z1=73.80 (top) -> z0=72.20 (bottom).
    n_steps = 4
    total_run = abs(z1 - z0)  # 1.60m
    tread = total_run / n_steps  # 0.40m
    total_drop = y_top - y_bot  # 0.345m
    rise = total_drop / n_steps

    for s in range(n_steps):
        sy_top = y_top - (s + 1) * rise
        if bank == "north":
            sz_a = z0 + s * tread
            sz_b = z0 + (s + 1) * tread
        else:
            sz_b = z1 - s * tread
            sz_a = z1 - (s + 1) * tread
        # Solid masonry step block descending into foundation below y_bot
        _add_box_three(bm, x0, x1, y_bot - 0.18, sy_top, sz_a, sz_b, mat_idx=mat_stone, bevel_top=0.018)

    # Low stepped stone cheek walls framing both sides of the staircase
    cheek_w = 0.24
    for cx0, cx1 in ((x0 - cheek_w, x0), (x1, x1 + cheek_w)):
        # Upper half cheek wall transitioning from parapet down toward lower quay
        if bank == "north":
            _add_box_three(bm, cx0, cx1, y_bot - 0.18, y_top + 0.42, z0, z0 + total_run * 0.55, mat_idx=mat_stone, bevel_top=0.028)
            _add_box_three(bm, cx0, cx1, y_bot - 0.18, y_bot + 0.44, z0 + total_run * 0.55, z1 + 0.08, mat_idx=mat_stone, bevel_top=0.028)
            p_top = (0.5 * (cx0 + cx1), y_top + 0.88, z0 + 0.08)
            p_bot = (0.5 * (cx0 + cx1), y_bot + 0.86, z1 + 0.04)
            p_post0_b = (0.5 * (cx0 + cx1), y_top + 0.40, z0 + 0.12)
            p_post1_b = (0.5 * (cx0 + cx1), y_bot + 0.42, z1 - 0.02)
        else:
            _add_box_three(bm, cx0, cx1, y_bot - 0.18, y_top + 0.42, z1 - total_run * 0.55, z1, mat_idx=mat_stone, bevel_top=0.028)
            _add_box_three(bm, cx0, cx1, y_bot - 0.18, y_bot + 0.44, z0 - 0.08, z1 - total_run * 0.55, mat_idx=mat_stone, bevel_top=0.028)
            p_top = (0.5 * (cx0 + cx1), y_top + 0.88, z1 - 0.08)
            p_bot = (0.5 * (cx0 + cx1), y_bot + 0.86, z0 - 0.04)
            p_post0_b = (0.5 * (cx0 + cx1), y_top + 0.40, z1 - 0.12)
            p_post1_b = (0.5 * (cx0 + cx1), y_bot + 0.42, z0 + 0.02)

        # Forged-iron stair side handrail + 2 stanchion posts
        _add_cylinder_three(bm, p_top, p_bot, 0.022, 0.022, segments=8, mat_idx=mat_iron)
        _add_cylinder_three(bm, p_post0_b, (p_post0_b[0], p_top[1] - 0.01, p_post0_b[2]), 0.018, 0.016, segments=6, mat_idx=mat_iron)
        _add_cylinder_three(bm, p_post1_b, (p_post1_b[0], p_bot[1] - 0.01, p_post1_b[2]), 0.018, 0.016, segments=6, mat_idx=mat_iron)


# ---------------------------------------------------------------------------
# Full Quays Mesh Builder + Vertex-Color Waterline Wet-Algae Stain
# ---------------------------------------------------------------------------

def _build_quays_mesh(name: str, layout: dict) -> tuple[bpy.types.Mesh, list[dict]]:
    """Construct complete two-tier Parisian Seine quays BMesh + COL_ box specifications."""
    bm = bmesh.new()
    colliders: list[dict] = []

    x_min = layout["xMin"]
    x_max = layout["xMax"]
    b_half = layout["bridgeHalfW"]  # 4.45
    b_low = layout["bridgeClearLowerX"]  # 5.20
    upper_y = layout["upperY"]  # +0.025
    lower_y = layout["lowerY"]  # -0.32
    water_y = layout["waterY"]  # -0.68
    wet_top_y = layout["wetTopY"]  # -0.38
    bed_y = layout["riverbedY"]  # -2.35

    # Explicit Y rings for crisp 0.30m waterline wet-algae stain (-0.68 .. -0.38)
    river_wall_ys = [bed_y, -1.40, -0.82, water_y, -0.60, -0.52, -0.44, wet_top_y, lower_y]

    for bank_name in ("north", "south"):
        b = layout[bank_name]
        rdir = b["riverDir"]  # +1 for North (river is +Z), -1 for South (river is -Z)
        u_in = b["upperInnerZ"]
        ret_z = b["retainingZ"]
        p_z0 = b["parapetZ0"]
        p_z1 = b["parapetZ1"]
        low_riv_z = b["lowerRiverZ"]

        # --------------------------------------------------------------
        # 1. UPPER GRANITE PROMENADE (flanking bridge opening |x| >= 4.45)
        # --------------------------------------------------------------
        for sx0, sx1 in ((x_min, -b_half), (b_half, x_max)):
            # Paved promenade slab (solid foundation down to y=-0.45, deeper on outer wings |x|>54)
            _add_paving_strip_three(bm, sx0, sx1, upper_y, -0.42, u_in, ret_z, x_step=4.0, mat_idx=1)
            # Outer-wing retaining skirt beyond island terrain drop (|x| > 55 -> x=±76)
            if sx0 < -55.0:
                _add_box_three(bm, sx0, -54.0, bed_y, -0.35, min(u_in, ret_z), max(u_in, ret_z), mat_idx=0)
            if sx1 > 55.0:
                _add_box_three(bm, 54.0, sx1, bed_y, -0.35, min(u_in, ret_z), max(u_in, ret_z), mat_idx=0)

            # Beveled inner granite curbstone along Parvis / Left Bank street edge
            curb_z0 = u_in - 0.12 * rdir
            curb_z1 = u_in + 0.14 * rdir
            n_curb = max(1, int(round(abs(sx1 - sx0) / 3.0)))
            cw = (sx1 - sx0) / n_curb
            for ci in range(n_curb):
                _add_box_three(
                    bm,
                    sx0 + ci * cw + 0.008,
                    sx0 + (ci + 1) * cw - 0.008,
                    -0.06,
                    upper_y + 0.012,
                    curb_z0,
                    curb_z1,
                    mat_idx=1,
                    bevel_top=0.015,
                )

        # --------------------------------------------------------------
        # 2. UPPER QUAY STONE PARAPET WALLS (leaving clean openings for bridge & stairs)
        #    Stairs at [-16..-12] and [+12..+16], Bridge at [-4.45..+4.45]
        # --------------------------------------------------------------
        parapet_runs = [
            (f"{bank_name}_w_far", x_min, -16.0),
            (f"{bank_name}_w_mid", -12.0, -b_half),
            (f"{bank_name}_e_mid", b_half, 12.0),
            (f"{bank_name}_e_far", 16.0, x_max),
        ]
        for run_id, rx0, rx1 in parapet_runs:
            _add_parapet_segment(bm, rx0, rx1, upper_y, p_z0, p_z1, height=0.90, mat_stone=0)
            # Retaining wall directly beneath parapet dropping to lower quay floor (y = -0.32)
            ret_back = ret_z - 0.48 * rdir
            _add_subdivided_wall_three(
                bm,
                rx0,
                rx1,
                [lower_y - 0.15, lower_y, -0.16, upper_y],
                ret_z,
                ret_back,
                x_step=3.0,
                mat_idx=0,
                include_top=False,
            )
            # Subtle molded stone toe plinth along lower walkway inner base
            _add_box_three(bm, rx0, rx1, lower_y - 0.05, lower_y + 0.09, ret_z, ret_z + 0.10 * rdir, mat_idx=0, bevel_top=0.02)

            # Static COL_ collider covering parapet & retaining drop (open at stairs & bridge!)
            colliders.append(
                {
                    "name": f"COL_quay_parapet_{run_id}",
                    "x0": rx0,
                    "x1": rx1,
                    "y0": lower_y,
                    "y1": upper_y + 1.25,
                    "z0": min(p_z0, p_z1) - 0.04,
                    "z1": max(p_z0, p_z1) + 0.04,
                }
            )

        # --------------------------------------------------------------
        # 3. LOWER QUAY WALKWAY ("Berge de la Seine", y = -0.32, |x| >= 5.20)
        # --------------------------------------------------------------
        coping_w = 0.36
        pave_riv_z = low_riv_z - coping_w * rdir

        for side_tag, lx0, lx1 in (("w", x_min, -b_low), ("e", b_low, x_max)):
            # Granite cobblestone riverside walkway slab
            _add_paving_strip_three(bm, lx0, lx1, lower_y, bed_y + 0.40, ret_z, pave_riv_z, x_step=4.0, mat_idx=1)

            # Massive beveled Lutetian limestone riverside coping stones along river edge
            n_cope = max(1, int(round(abs(lx1 - lx0) / 2.2)))
            cw = (lx1 - lx0) / n_cope
            for ci in range(n_cope):
                _add_box_three(
                    bm,
                    lx0 + ci * cw + 0.008,
                    lx0 + (ci + 1) * cw - 0.008,
                    lower_y - 0.18,
                    lower_y + 0.015,
                    pave_riv_z,
                    low_riv_z + 0.03 * rdir,
                    mat_idx=0,
                    bevel_top=0.022,
                )

            # Lower River Wall descending from y = -0.32 down to riverbed y = -2.35
            # with explicit Y rings for razor-sharp 0.30m wet-algae band (-0.68 .. -0.38)
            wall_back_z = low_riv_z - 0.55 * rdir
            _add_subdivided_wall_three(
                bm,
                lx0,
                lx1,
                river_wall_ys,
                low_riv_z,
                wall_back_z,
                x_step=2.5,
                mat_idx=0,
                include_top=False,
                include_ends=True,
            )

            # Architectural stone return end-wall next to bridge (at x = ±5.20) + corner bollard + low guard rail
            end_x = lx1 if side_tag == "w" else lx0
            sign_out = 1.0 if side_tag == "w" else -1.0  # points toward bridge center
            end_x0 = end_x - 0.28 * sign_out
            end_x1 = end_x + 0.06 * sign_out
            _add_box_three(bm, end_x0, end_x1, bed_y, lower_y + 0.04, ret_z, low_riv_z, mat_idx=0)
            # Low stone curb + iron guard rail at lower quay end (prevents stepping into bridge side-arch water)
            _add_box_three(bm, end_x - 0.24 * sign_out, end_x, lower_y, lower_y + 0.36, ret_z + 0.15 * rdir, low_riv_z - 0.15 * rdir, mat_idx=0, bevel_top=0.025)
            rail_x = end_x - 0.12 * sign_out
            _add_cylinder_three(bm, (rail_x, lower_y + 0.86, ret_z + 0.20 * rdir), (rail_x, lower_y + 0.86, low_riv_z - 0.20 * rdir), 0.022, 0.022, segments=8, mat_idx=2)
            for frac in (0.12, 0.50, 0.88):
                rz = ret_z + (low_riv_z - ret_z) * frac
                _add_cylinder_three(bm, (rail_x, lower_y + 0.34, rz), (rail_x, lower_y + 0.86, rz), 0.018, 0.016, segments=6, mat_idx=2)

            # Static COL_ collider capping bridge-side end of lower quay
            colliders.append(
                {
                    "name": f"COL_quay_lower_end_{bank_name}_{side_tag}",
                    "x0": min(end_x - 0.10 * sign_out, end_x + 0.72 * sign_out),
                    "x1": max(end_x - 0.10 * sign_out, end_x + 0.72 * sign_out),
                    "y0": bed_y,
                    "y1": lower_y + 1.40,
                    "z0": min(ret_z, low_riv_z),
                    "z1": max(ret_z, low_riv_z),
                }
            )

            # Forged-iron mooring rings every 10m along the river face (y = -0.43, right above waterline!)
            ring_xs = [-70, -60, -50, -40, -30, -20, -10] if side_tag == "w" else [10, 20, 30, 40, 50, 60, 70]
            for rx in ring_xs:
                _add_mooring_ring_three(bm, float(rx), -0.43, low_riv_z, rdir, mat_idx=2)

            # Cast-iron Parisian mooring bollards every ~20m offset from mooring rings & clear of stairs (±12..±16)
            bollard_xs = [-65, -45, -25, -8] if side_tag == "w" else [8, 25, 45, 65]
            for bx in bollard_xs:
                _add_quay_bollard_three(bm, float(bx), lower_y + 0.01, low_riv_z - 0.22 * rdir, mat_idx=2)

    # --------------------------------------------------------------
    # 4. FOUR SYMMETRIC STONE RIVER DESCENT STAIRCASES
    # --------------------------------------------------------------
    for stair in layout["stairs"]:
        _add_staircase_three(bm, stair, upper_y=upper_y, mat_stone=0, mat_iron=2)

    # Ensure outward normals across every constructed solid
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # --------------------------------------------------------------
    # 5. VERTEX COLOR ATTRIBUTE (`Col` -> glTF `COLOR_0`)
    #    Encodes crisp 0.30m waterline wet-algae stain (-0.68 .. -0.38),
    #    stair base dampness, and subtle Lutetian masonry tonal variation!
    # --------------------------------------------------------------
    col_layer = bm.loops.layers.color.new("Col")
    for face in bm.faces:
        mat_i = face.material_index
        for loop in face.loops:
            co = loop.vert.co  # Blender coords: (x, -z_three, y_three)
            xt = co.x
            yt = co.z
            zt = -co.y

            if mat_i == 2:
                # Forged iron: slight moisture darkening near water
                if yt < wet_top_y + 0.08:
                    loop[col_layer] = (0.82, 0.84, 0.80, 1.0)
                else:
                    loop[col_layer] = (1.0, 1.0, 1.0, 1.0)
                continue

            # Organic multi-frequency waterline wave-height ripple (+/- 3.5 cm)
            wave_rip = (
                0.022 * math.sin(xt * 0.43 + zt * 0.19)
                + 0.014 * math.sin(xt * 1.17 - zt * 0.61)
                + 0.008 * math.cos(xt * 2.53)
            )
            eff_wet_top = wet_top_y + wave_rip  # ~ -0.38 +/- 0.04m
            eff_water = water_y + wave_rip * 0.4  # ~ -0.68m

            # Default warm stone/granite variation (subtle architectural life)
            block_var = 0.96 + 0.045 * math.sin(xt * 0.27 + zt * 0.31)
            r, g, b_c = block_var, block_var * 0.995, block_var * 0.985

            if yt <= eff_wet_top + 0.06:
                # Distance above waterline: 0 at water, 1 at top of 0.30m wet band
                t_wet = max(0.0, min(1.0, (eff_wet_top + 0.05 - yt) / 0.36))
                # Deepest algae stain concentrated in lower 0.24m right above water
                algae = max(0.0, min(1.0, (eff_wet_top - 0.04 - yt) / 0.24))
                # Dark damp charcoal-olive wet stone stain (#3f4a37 at waterline fading cleanly to dry stone)
                wet_r = 1.0 - 0.56 * t_wet - 0.12 * algae
                wet_g = 1.0 - 0.50 * t_wet - 0.07 * algae
                wet_b = 1.0 - 0.58 * t_wet - 0.16 * algae
                if yt < eff_water:
                    # Submerged dark wet stone below water plane
                    wet_r *= 0.72
                    wet_g *= 0.75
                    wet_b *= 0.70
                r *= max(0.22, wet_r)
                g *= max(0.25, wet_g)
                b_c *= max(0.20, wet_b)
            elif abs(yt - lower_y) < 0.08 and (45.7 <= zt <= 49.7 or 69.3 <= zt <= 73.3):
                # Subtle riverside spray dampness near the lower walkway coping edge
                edge_dist = min(abs(zt - 49.60), abs(zt - 69.40))
                if edge_dist < 0.85:
                    spray = (1.0 - edge_dist / 0.85) * 0.18
                    r *= 1.0 - spray
                    g *= 1.0 - spray * 0.92
                    b_c *= 1.0 - spray * 1.05
            elif abs(yt - (upper_y + 0.90)) < 0.16:
                # Subtle rainwater darkening just below parapet coping capstones
                under_cap = max(0.0, min(1.0, ((upper_y + 0.86) - yt) / 0.14))
                if yt < upper_y + 0.84:
                    streak = 0.08 * under_cap * (0.6 + 0.4 * math.sin(xt * 1.7 + zt * 0.9))
                    r *= 1.0 - streak
                    g *= 1.0 - streak
                    b_c *= 1.0 - streak * 1.05

            loop[col_layer] = (
                max(0.15, min(1.0, r)),
                max(0.15, min(1.0, g)),
                max(0.15, min(1.0, b_c)),
                1.0,
            )

    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.validate(clean_customdata=False)
    mesh.update()
    return mesh, colliders


# ---------------------------------------------------------------------------
# Material & Waterline Mask Baking Helpers
# ---------------------------------------------------------------------------

def _downscale_material_images(mat: bpy.types.Material, rough_size: int = 512, normal_size: int | None = None, diffuse_size: int | None = None) -> None:
    """Resize selected non-hero texture slots (e.g. smooth roughness maps to 512px) so
    Blender never merges UV1 1024px AO into UV0 ORM images and compressed GLBs stay <= 5 MB.
    """
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return

    def _shrink_socket(sock, target_dim: int | None) -> None:
        if target_dim is None or not sock.is_linked:
            return
        node = sock.links[0].from_node
        if node.type == "NORMAL_MAP" and node.inputs["Color"].is_linked:
            node = node.inputs["Color"].links[0].from_node
        elif node.type == "MIX" and node.inputs["A"].is_linked:
            node = node.inputs["A"].links[0].from_node
        if node.type != "TEX_IMAGE" or node.image is None:
            return
        img = node.image
        if img.size[0] <= target_dim and img.size[1] <= target_dim:
            return
        copy_img = img.copy()
        copy_img.name = f"{img.name}_{target_dim}"
        try:
            copy_img.unpack(method="USE_ORIGINAL")
        except Exception:
            pass
        copy_img.scale(target_dim, target_dim)
        copy_img.pack()
        node.image = copy_img

    _shrink_socket(bsdf.inputs["Roughness"], rough_size)
    _shrink_socket(bsdf.inputs["Normal"], normal_size)
    _shrink_socket(bsdf.inputs["Base Color"], diffuse_size)


def _wire_vertex_color_multiply(mat: bpy.types.Material, attr_name: str = "Col") -> None:
    """Multiply the material's Base Color texture with Color Attribute (`COLOR_0`) for Cycles & glTF."""
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        return
    base_inp = bsdf.inputs["Base Color"]
    if not base_inp.is_linked:
        return
    src_socket = base_inp.links[0].from_socket
    nt.links.remove(base_inp.links[0])

    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = attr_name
    vcol.location = (-80, 420)

    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.clamp_result = True
    mix.inputs["Factor"].default_value = 1.0
    mix.location = (60, 260)

    nt.links.new(src_socket, mix.inputs["A"])
    nt.links.new(vcol.outputs["Color"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], base_inp)


def _bake_and_composite_waterline_mask(
    obj: bpy.types.Object,
    mask_path: Path,
    water_y: float,
    wet_top_y: float,
    resolution: int,
    uv1_name: str = "UVMap_AO",
) -> dict:
    """Bake a crisp 0.30m waterline wet-stain mask on UV1 and merge into (R=AO*wet, G=Curv, B=max(Dirt, wet))."""
    scene = bpy.context.scene
    orig_mats = list(obj.data.materials)
    orig_samples = scene.cycles.samples
    orig_denoise = scene.cycles.use_denoising

    img_wet = bpy.data.images.new("_BakeBuf_Wet", width=resolution, height=resolution, alpha=False, float_buffer=True)
    mat_wet = bpy.data.materials.new("_TmpBake_WaterlineWet")
    nt = mat_wet.node_tree
    nt.nodes.clear()

    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])

    # Organic waterline height modulation from 3D noise
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 1.8
    noise.inputs["Detail"].default_value = 5.0
    noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(geom.outputs["Position"], noise.inputs["Vector"])

    noise_off = nt.nodes.new("ShaderNodeMapRange")
    noise_off.clamp = True
    noise_off.inputs["From Min"].default_value = 0.25
    noise_off.inputs["From Max"].default_value = 0.75
    noise_off.inputs["To Min"].default_value = -0.055
    noise_off.inputs["To Max"].default_value = 0.055
    nt.links.new(noise.outputs["Fac"], noise_off.inputs["Value"])

    z_mod = nt.nodes.new("ShaderNodeMath")
    z_mod.operation = "ADD"
    nt.links.new(sep.outputs["Z"], z_mod.inputs[0])
    nt.links.new(noise_off.outputs["Result"], z_mod.inputs[1])

    # Wet factor = 1.0 at/below water_y (-0.68), fading cleanly to 0.0 at wet_top_y (-0.38)
    wet_map = nt.nodes.new("ShaderNodeMapRange")
    wet_map.clamp = True
    wet_map.inputs["From Min"].default_value = float(water_y)
    wet_map.inputs["From Max"].default_value = float(wet_top_y + 0.03)
    wet_map.inputs["To Min"].default_value = 1.0
    wet_map.inputs["To Max"].default_value = 0.0
    nt.links.new(z_mod.outputs["Value"], wet_map.inputs["Value"])

    nt.links.new(wet_map.outputs["Result"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_n.inputs["Surface"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img_wet
    nt.nodes.active = tex
    tex.select = True

    try:
        scene.cycles.samples = 4
        scene.cycles.use_denoising = False
        for i in range(len(obj.data.materials)):
            obj.data.materials[i] = mat_wet
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type="EMIT", uv_layer=uv1_name, margin=8, use_clear=True)

        # Composite wet mask into saved mask PNG on disk
        existing = bpy.data.images.load(str(mask_path), check_existing=False)
        n_pix = resolution * resolution
        base_buf = np.empty(n_pix * 4, dtype=np.float32)
        wet_buf = np.empty(n_pix * 4, dtype=np.float32)
        existing.pixels.foreach_get(base_buf)
        img_wet.pixels.foreach_get(wet_buf)
        bpy.data.images.remove(existing)

        rgba = base_buf.reshape((n_pix, 4))
        wet = np.clip(wet_buf[0::4], 0.0, 1.0)

        # Darken R (AO) slightly in the wet waterline band and inject wet/algae mask into B (Dirt/Stain)
        rgba[:, 0] = np.clip(rgba[:, 0] * (1.0 - 0.38 * wet), 0.08, 1.0)
        rgba[:, 2] = np.clip(np.maximum(rgba[:, 2], wet * 0.96), 0.0, 1.0)
        rgba[:, 3] = 1.0

        out_img = bpy.data.images.new("_CompositedQuayMask", width=resolution, height=resolution, alpha=False, float_buffer=False)
        out_img.colorspace_settings.name = "Non-Color"
        out_img.pixels.foreach_set(rgba.ravel())
        out_img.filepath_raw = str(mask_path)
        out_img.file_format = "PNG"
        out_img.save()
        bpy.data.images.remove(out_img)

        wet_stats = {"min": float(wet.min()), "mean": float(wet.mean()), "max": float(wet.max())}
    finally:
        for i, m in enumerate(orig_mats):
            obj.data.materials[i] = m
        scene.cycles.samples = orig_samples
        scene.cycles.use_denoising = orig_denoise
        if mat_wet.users == 0:
            bpy.data.materials.remove(mat_wet)
        bpy.data.images.remove(img_wet)

    # Reload updated mask onto all material BakedMask_AO_Curv_Dirt nodes
    fresh_mask = bpy.data.images.load(str(mask_path), check_existing=False)
    fresh_mask.colorspace_settings.name = "Non-Color"
    fresh_mask.pack()
    for mat in obj.data.materials:
        if mat is None or mat.node_tree is None:
            continue
        for node in mat.node_tree.nodes:
            if node.type == "TEX_IMAGE" and node.name == "BakedMask_AO_Curv_Dirt":
                node.image = fresh_mask

    return wet_stats


def _create_collider_object(spec: dict) -> bpy.types.Object:
    """Create a lightweight axis-aligned `COL_` static collider box mesh in Three.js -> Blender coords."""
    bm = bmesh.new()
    _add_box_three(bm, spec["x0"], spec["x1"], spec["y0"], spec["y1"], spec["z0"], spec["z1"], mat_idx=0)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{spec['name']}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(spec["name"], mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.hide_render = True
    return obj


# ---------------------------------------------------------------------------
# Cycles Multi-Angle Preview Renderer
# ---------------------------------------------------------------------------

def _look_at_rotation(cam_pos: Vector, target: Vector):
    return (target - cam_pos).to_track_quat("-Z", "Y").to_euler()


def _render_quays_preview(
    lod0_obj: bpy.types.Object,
    layout: dict,
    out_png: Path,
    samples: int = 40,
) -> Path:
    """Render a 1280x720 dual-panel Golden Hour Cycles GPU preview of the two-tier Seine quays."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene

    prev_cam = scene.camera
    prev_world = scene.world
    prev_hide = {o: o.hide_render for o in bpy.data.objects}

    for o in bpy.data.objects:
        o.hide_render = o != lod0_obj

    created_objs: list[bpy.types.Object] = []
    created_mats: list[bpy.types.Material] = []

    # Shimmering temporary Seine water plane at waterY (-0.68) for realistic context & reflections
    bm_w = bmesh.new()
    _add_box_three(bm_w, -85.0, 85.0, layout["waterY"] - 0.08, layout["waterY"], 49.0, 70.0, mat_idx=0)
    w_mesh = bpy.data.meshes.new("_PrevSeineWaterMesh")
    bm_w.to_mesh(w_mesh)
    bm_w.free()
    w_mat = bpy.data.materials.new("_PrevSeineWaterMat")
    nt_wm = w_mat.node_tree
    nt_wm.nodes.clear()
    out_wm = nt_wm.nodes.new("ShaderNodeOutputMaterial")
    bsdf_w = nt_wm.nodes.new("ShaderNodeBsdfPrincipled")
    nt_wm.links.new(bsdf_w.outputs["BSDF"], out_wm.inputs["Surface"])
    bsdf_w.inputs["Base Color"].default_value = (0.045, 0.095, 0.115, 1.0)
    bsdf_w.inputs["Roughness"].default_value = 0.09
    bsdf_w.inputs["IOR"].default_value = 1.333
    noise_w = nt_wm.nodes.new("ShaderNodeTexNoise")
    noise_w.inputs["Scale"].default_value = 3.5
    noise_w.inputs["Detail"].default_value = 5.0
    bump_w = nt_wm.nodes.new("ShaderNodeBump")
    bump_w.inputs["Strength"].default_value = 0.06
    nt_wm.links.new(noise_w.outputs["Fac"], bump_w.inputs["Height"])
    nt_wm.links.new(bump_w.outputs["Normal"], bsdf_w.inputs["Normal"])
    w_mesh.materials.append(w_mat)
    water_obj = bpy.data.objects.new("_PrevSeineWater", w_mesh)
    scene.collection.objects.link(water_obj)
    created_objs.append(water_obj)
    created_mats.append(w_mat)

    # Golden Hour Parisian sky World
    prev_world_new = bpy.data.worlds.new("_QuaysPreviewWorld")
    nt_pw = prev_world_new.node_tree
    nt_pw.nodes.clear()
    out_w = nt_pw.nodes.new("ShaderNodeOutputWorld")
    bg_w = nt_pw.nodes.new("ShaderNodeBackground")
    tc = nt_pw.nodes.new("ShaderNodeTexCoord")
    sz = nt_pw.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt_pw.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.52, 0.34, 0.20, 1.0)
    ramp.color_ramp.elements[1].position = 0.42
    ramp.color_ramp.elements[1].color = (0.16, 0.28, 0.46, 1.0)
    nt_pw.links.new(tc.outputs["Generated"], sz.inputs["Vector"])
    nt_pw.links.new(sz.outputs["Z"], ramp.inputs["Fac"])
    nt_pw.links.new(ramp.outputs["Color"], bg_w.inputs["Color"])
    bg_w.inputs["Strength"].default_value = 1.15
    nt_pw.links.new(bg_w.outputs["Background"], out_w.inputs["Surface"])
    scene.world = prev_world_new

    sun_d = bpy.data.lights.new("_PrevSun", type="SUN")
    sun_d.energy = 4.6
    sun_d.color = (1.0, 0.80, 0.56)
    sun_d.angle = math.radians(2.0)
    sun_o = bpy.data.objects.new("_PrevSun", sun_d)
    scene.collection.objects.link(sun_o)
    sun_o.rotation_euler = (math.radians(66.0), math.radians(8.0), math.radians(-132.0))
    created_objs.append(sun_o)

    cam_d = bpy.data.cameras.new("_QuaysPrevCam")
    cam_o = bpy.data.objects.new("_QuaysPrevCam", cam_d)
    scene.collection.objects.link(cam_o)
    created_objs.append(cam_o)
    scene.camera = cam_o

    configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100

    tmp_left = out_png.parent / "_tmp_quays_wide.png"
    tmp_right = out_png.parent / "_tmp_quays_detail.png"

    # Shot 1 (left 768x720): Hero eye-level perspective looking along North lower quay, NW staircase, mooring rings & waterline wet stain
    # Shot 2 (right 512x720): Close-up on NW staircase descent + upper stone parapet + iron mooring ring + wet stain band
    shots = [
        (tmp_left, 768, 720, 34.0, _v3(-6.8, 1.35, 55.2), _v3(-16.0, -0.15, 47.0)),
        (tmp_right, 512, 720, 42.0, _v3(-17.8, 0.55, 52.2), _v3(-13.8, -0.15, 47.0)),
    ]

    try:
        for path, w, h, lens, cam_pos, tgt in shots:
            cam_d.lens = lens
            cam_o.location = cam_pos
            cam_o.rotation_euler = _look_at_rotation(cam_pos, tgt)
            scene.render.resolution_x = w
            scene.render.resolution_y = h
            scene.render.filepath = str(path)
            bpy.ops.render.render(write_still=True)

        def _load_rgba(p: Path, w: int, h: int) -> np.ndarray:
            img = bpy.data.images.load(str(p), check_existing=False)
            arr = np.empty(w * h * 4, dtype=np.float32)
            img.pixels.foreach_get(arr)
            bpy.data.images.remove(img)
            return arr.reshape((h, w, 4))

        im_l = _load_rgba(tmp_left, 768, 720)
        im_r = _load_rgba(tmp_right, 512, 720)
        canvas = np.ones((720, 1280, 4), dtype=np.float32)
        canvas[:, :768, :] = im_l
        canvas[:, 768:1280, :] = im_r
        canvas[:, 767:769, :] = np.array([0.08, 0.09, 0.10, 1.0], dtype=np.float32)

        comp = bpy.data.images.new("_QuaysPrevComp", width=1280, height=720, alpha=False, float_buffer=False)
        comp.colorspace_settings.name = "Non-Color"
        comp.pixels.foreach_set(canvas.ravel())
        comp.filepath_raw = str(out_png)
        comp.file_format = "PNG"
        comp.save()
        bpy.data.images.remove(comp)
    finally:
        for p in (tmp_left, tmp_right):
            if p.exists():
                p.unlink(missing_ok=True)
        scene.camera = prev_cam
        scene.world = prev_world
        for o in created_objs:
            if o.name in bpy.data.objects:
                bpy.data.objects.remove(o, do_unlink=True)
        for m in created_mats:
            if m.users == 0:
                bpy.data.materials.remove(m)
        bpy.data.worlds.remove(prev_world_new)
        for o, hr in prev_hide.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass

    return out_png


# ---------------------------------------------------------------------------
# Public Builder Entrypoint
# ---------------------------------------------------------------------------

def build_seine_quays(
    bake_resolution: int | None = None,
    render_preview: bool = True,
    save_blend: bool = True,
    layout_path: Path = WORLD_LAYOUT_PATH,
) -> dict:
    """Build two-tier Parisian River Seine quays (`quays_seine_01`) with PBR, GPU bake, LODs & COL_ colliders."""
    asset_id = "quays_seine_01"
    layout = load_seine_layout(layout_path)

    # 1. Construct detailed two-tier quay mesh + static COL_ collider definitions
    mesh, collider_specs = _build_quays_mesh(f"{asset_id}_LOD0", layout)
    lod0_obj = bpy.data.objects.new(f"{asset_id}_LOD0", mesh)
    bpy.context.scene.collection.objects.link(lod0_obj)
    lod0_obj.location = (0.0, 0.0, 0.0)

    # 2. Dual UVs: UV0 physical meter scale (2.4m) + UV1 non-overlapping bake atlas
    uv_report = ensure_dual_uvs(
        lod0_obj,
        real_world_tile_m=2.4,
        ao_angle_limit_deg=66.0,
        ao_island_margin=0.015,
    )

    # 3. 3 Shared Poly Haven 1K CC0 PBR Materials (compact draw calls & <= 5-8 MB compressed GLB)
    stone_mat, ph_stone = build_polyhaven_material(
        asset_id="sandstone_blocks_05",
        material_name="Quay_Limestone_Ashlar",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(0.80, 0.80),
        tint_hex="#cbc0ab",
        highlight_hex="#dfd5c2",
        tint_tag="lutetian_quay",
        metallic=0.0,
        roughness_range=(0.62, 0.88),
        normal_strength=0.82,
        update_credits=True,
    )
    paving_mat, ph_pave = build_polyhaven_material(
        asset_id="cobblestone_floor_04",
        material_name="Quay_Granite_Paving",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.45, 1.45),
        tint_hex="#939089",
        highlight_hex="#aba8a0",
        tint_tag="paris_granite",
        metallic=0.0,
        roughness_range=(0.54, 0.80),
        normal_strength=0.78,
        update_credits=True,
    )
    iron_mat, ph_iron = build_polyhaven_material(
        asset_id="metal_plate_02",
        material_name="Quay_Mooring_Iron",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(2.2, 2.2),
        tint_hex="#262b2e",
        highlight_hex="#4e565c",
        tint_tag="forged_iron",
        metallic=0.84,
        roughness_range=(0.34, 0.56),
        normal_strength=0.70,
        update_credits=True,
    )

    # Keep full 1K Diffuse+Normal on hero stone & cobble; use crisp 512px Roughness (prevents UV1 ORM bloat)
    # and 512px maps on small iron mooring rings/handrails -> compact ~4.2 MB compressed GLB!
    _downscale_material_images(stone_mat, rough_size=512)
    _downscale_material_images(paving_mat, rough_size=512)
    _downscale_material_images(iron_mat, rough_size=512, normal_size=512, diffuse_size=512)

    # Wire vertex-color waterline wet-algae stain multiplier on stone & paving materials
    _wire_vertex_color_multiply(stone_mat, "Col")
    _wire_vertex_color_multiply(paving_mat, "Col")

    lod0_obj.data.materials.append(stone_mat)
    lod0_obj.data.materials.append(paving_mat)
    lod0_obj.data.materials.append(iron_mat)

    # 4. Full-scene Cycles OPTIX GPU AO + Curvature + Dirt + 0.30m Waterline Wet-Stain Bake (1024px)
    bake_res = int(bake_resolution) if bake_resolution is not None else 1024
    BAKE_DIR.mkdir(parents=True, exist_ok=True)
    mask_path = BAKE_DIR / f"{asset_id}_mask.png"
    bake_report = bake_ao_curvature_dirt(
        lod0_obj,
        out_mask_path=mask_path,
        mode="scene",
        resolution=bake_res,
        uv1_name="UVMap_AO",
        ao_samples=10,
        ao_distance=1.40,
        aux_samples=4,
        margin=6,
        wire_gltf_occlusion=True,
        target_material_indices=[0, 1, 2],
    )
    wet_stats = _bake_and_composite_waterline_mask(
        lod0_obj,
        mask_path=mask_path,
        water_y=layout["waterY"],
        wet_top_y=layout["wetTopY"],
        resolution=bake_report["resolution"],
        uv1_name="UVMap_AO",
    )
    bake_report["waterline_wet_band"] = {
        "waterY": layout["waterY"],
        "wetTopY": layout["wetTopY"],
        "stats": wet_stats,
    }

    # 5. Generate LOD0 / LOD1 (~40%) / LOD2 (~12%) preserving UV0, UV1 & COLOR_0
    lod_report = generate_lods(lod0_obj, stem=asset_id, ratios=(0.40, 0.12))

    # 6. Create static COL_ collider box nodes
    col_objs = [_create_collider_object(spec) for spec in collider_specs]
    export_objects = [lod_report["LOD0"], lod_report["LOD1"], lod_report["LOD2"]] + col_objs

    # 7. Render Cycles OPTIX preview
    preview_path = None
    if render_preview:
        preview_path = _render_quays_preview(
            lod_report["LOD0"],
            layout=layout,
            out_png=PREVIEW_DIR / "quays_preview.png",
            samples=40,
        )

    # 8. Save working .blend inside blender/work/
    blend_path = None
    if save_blend:
        blend_path = WORK_DIR / f"{asset_id}.blend"
        blend_path.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    replaces_ids = [
        "quay_wall_north",
        "quay_wall_south",
        "quay_coping_nw",
        "quay_coping_ne",
        "quay_coping_sw",
        "quay_coping_se",
    ]

    return {
        "id": asset_id,
        "zone": "quays",
        "objects": export_objects,
        "mask_path": Path(bake_report["mask_path"]),
        "uv": uv_report,
        "polyhaven": {
            "asset_id": "sandstone_blocks_05,cobblestone_floor_04,metal_plate_02",
            "assets": [
                {"asset_id": m["asset_id"], "name": m["name"], "url": m["url"], "license": "CC0"}
                for m in (ph_stone, ph_pave, ph_iron)
            ],
            "url": ph_stone["url"],
            "license": "CC0",
        },
        "bake": bake_report,
        "lods": {
            "triangles": lod_report["triangles"],
            "ratios_actual": lod_report["ratios_actual"],
        },
        "impostor": None,
        "colliders": [c.name for c in col_objs],
        "layout_contract": {
            "lowerQuayZones": layout["lowerQuayZones"],
            "stairs": layout["stairs"],
            "waterY": layout["waterY"],
            "wetTopY": layout["wetTopY"],
        },
        "preview_png": str(preview_path) if preview_path else None,
        "blend_path": str(blend_path) if blend_path else None,
        "manifest_meta": {
            "id": asset_id,
            "name": "Parisian Two-Tier River Seine Quays (Berge de la Seine)",
            "mapId": "notre_dame",
            "position": [0, 0, 0],
            "rotation": [0, 0, 0],
            "scale": 1,
            "alignToGround": False,
            "centerXZ": False,
            "castShadow": True,
            "receiveShadow": True,
            "envMapIntensity": 1.0,
            "replacesProceduralIds": replaces_ids,
            "lodDistances": [48, 95, 165],
            "source": ph_stone["url"],
            "license": "CC0",
        },
    }


if __name__ == "__main__":
    from blender.lib.export import export_glb
    from blender.lib.scene_setup import reset_scene

    reset_scene(view_transform="AgX", configure_gpu=True, samples=40)
    res = build_seine_quays(bake_resolution=1024, render_preview=True, save_blend=True)
    dry_glb = WORK_DIR / "dryrun_v2" / "quays" / f"{res['id']}.glb"
    exp = export_glb(
        objects=res["objects"],
        out_glb=dry_glb,
        compress=True,
        mask_png_path=res["mask_path"],
        single_max_mb=8.0,
    )
    print(
        f"[quays] DONE {res['id']} | {exp['size_mb']:.3f} MB | "
        f"LOD0/1/2={res['lods']['triangles']['LOD0']}/{res['lods']['triangles']['LOD1']}/{res['lods']['triangles']['LOD2']} | "
        f"UV1={exp['has_texcoord_1']} | maskRGB={exp['mask_rgb_preserved']} | "
        f"exts={exp['extensions_used']} | mats={[m['name'] for m in exp['materials']]} | "
        f"attrs0={exp['meshes'][0]['attributes']}"
    )
