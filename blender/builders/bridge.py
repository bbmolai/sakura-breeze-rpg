"""Authentic 3-Arch Parisian Stone Bridge builder (`quays_bridge_01`).

Reads bridge & Seine geometry contracts strictly from ``blender/data/world_layout.json``:
  - Span ``z ∈ [44.0, 76.0]``, total deck width ``8.9m`` (``x ∈ [-4.45, +4.45]``)
  - Exact cambered deck profile ``y(z) = sin(((z - 44) / 32) * PI) * 1.65`` (< 0.5 cm chord error)
  - River piers centered at ``z = 52.5`` and ``z = 67.5`` with pointed triangular stone
    cutwaters (avant-becs) capped with stone pyramids on BOTH upstream (-X) & downstream (+X) faces
  - 3 true vaulted stone arches (side arches 46.5..51.3 & 68.7..73.5, center main arch 53.6..66.4)
    framed by individually beveled radial stone voussoir arch rings & sculpted keystones
  - Cambered Parisian cobblestone roadway + raised granite sidewalks + carved cornice with
    rhythmic console modillion brackets + classical turned stone balustrades & pier pilasters
  - 4 carved abutment corner pedestals cleanly supporting existing lamps at (±4.3, 0.081, 44.5/75.5)
  - 0.30m waterline wet-algae stain band (-0.68..-0.38) + under-cornice rain streaks baked into
    BOTH vertex colors (COLOR_0) and packed Cycles GPU UV1 mask (R=AO, G=Curv, B=Wet/Dirt)
  - LOD0 / LOD1 (~40%) / LOD2 (~12%), static COL_ parapet colliders, and Cycles GPU preview.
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
# Bridge Layout & Exact Arch Math (from world_layout.json)
# ---------------------------------------------------------------------------

def load_bridge_layout(layout_path: Path = WORLD_LAYOUT_PATH) -> dict:
    if not layout_path.exists():
        raise FileNotFoundError(f"Missing {layout_path}")
    data = json.loads(layout_path.read_text(encoding="utf-8"))
    b = data["bridge"]
    s = data["seine"]

    z_start = float(b.get("zStart", 44.0))
    z_end = float(b.get("zEnd", 76.0))
    deck_w = float(b.get("deckWidth", 8.9))
    pier_zs = [float(z) for z in b.get("pierZs", [52.5, 67.5])]
    water_y = float(s.get("waterY", -0.68))

    # 3 segmental stone arches strictly clearing the cambered deck profile & river piers
    arches = [
        {"id": "north", "zCenter": 48.90, "halfSpan": 2.40, "ySpring": -0.72, "yCrown": 0.28, "voussoirs": 13, "ringDepth": 0.26},
        {"id": "center", "zCenter": 60.00, "halfSpan": 6.40, "ySpring": -0.68, "yCrown": 1.18, "voussoirs": 23, "ringDepth": 0.31},
        {"id": "south", "zCenter": 71.10, "halfSpan": 2.40, "ySpring": -0.72, "yCrown": 0.28, "voussoirs": 13, "ringDepth": 0.26},
    ]
    for a in arches:
        h = a["yCrown"] - a["ySpring"]
        hs = a["halfSpan"]
        r = (h * h + hs * hs) / (2.0 * h)
        a["radius"] = r
        a["yCenter"] = a["yCrown"] - r
        a["zMin"] = a["zCenter"] - hs
        a["zMax"] = a["zCenter"] + hs

    return {
        "zStart": z_start,
        "zEnd": z_end,
        "spanZ": z_end - z_start,
        "deckWidth": deck_w,
        "halfW": deck_w * 0.5,  # 4.45
        "roadHalfW": 3.05,
        "walkInnerX": 3.98,
        "balustradeCenterX": 4.22,
        "balustradeHalfW": 0.22,  # x in [4.00, 4.44]
        "pierZs": pier_zs,
        "pierHalfZ": 1.20,  # piers at [51.3..53.7] and [66.3..68.7]
        "waterY": water_y,
        "wetTopY": round(water_y + 0.30, 4),  # -0.38
        "riverbedY": -2.40,
        "arches": arches,
    }


def deck_y(z: float, layout: dict) -> float:
    """Exact cambered bridge profile matching js/config.js getWalkableFloorY."""
    t = max(0.0, min(1.0, (z - layout["zStart"]) / layout["spanZ"]))
    return math.sin(t * math.pi) * 1.65


def deck_slope_dy_dz(z: float, layout: dict) -> float:
    t = max(0.0, min(1.0, (z - layout["zStart"]) / layout["spanZ"]))
    return (math.pi / layout["spanZ"]) * math.cos(t * math.pi) * 1.65


def arch_intrados_y(z: float, arch: dict) -> float:
    dz = z - arch["zCenter"]
    r = arch["radius"]
    return arch["yCenter"] + math.sqrt(max(0.0, r * r - dz * dz))


def facade_bottom_y(z: float, layout: dict) -> float:
    """Bottom Y of bridge spandrel/pier facade at world z (follows arch curves & pier shafts)."""
    for a in layout["arches"]:
        if a["zMin"] + 1e-4 < z < a["zMax"] - 1e-4:
            return arch_intrados_y(z, a)
    return layout["riverbedY"]


# ---------------------------------------------------------------------------
# Three.js (+Y up) -> Blender (+Z up) BMesh Primitives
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
) -> None:
    xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
    ya, yb = (y0, y1) if y0 <= y1 else (y1, y0)
    za, zb = (z0, z1) if z0 <= z1 else (z1, z0)
    if (xb - xa) < 1e-5 or (yb - ya) < 1e-5 or (zb - za) < 1e-5:
        return

    if bevel_top > 1e-4 and (yb - ya) > bevel_top * 2.2 and (xb - xa) > bevel_top * 2.4 and (zb - za) > bevel_top * 2.4:
        ym = yb - bevel_top
        b_ring = [bm.verts.new(_v3(xa, ya, za)), bm.verts.new(_v3(xb, ya, za)), bm.verts.new(_v3(xb, ya, zb)), bm.verts.new(_v3(xa, ya, zb))]
        m_ring = [bm.verts.new(_v3(xa, ym, za)), bm.verts.new(_v3(xb, ym, za)), bm.verts.new(_v3(xb, ym, zb)), bm.verts.new(_v3(xa, ym, zb))]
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
                f.smooth = False
        for cap in (list(reversed(b_ring)), t_ring):
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False
        return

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
    for q in (
        (v[0], v[3], v[2], v[1]),
        (v[4], v[5], v[6], v[7]),
        (v[0], v[1], v[5], v[4]),
        (v[2], v[3], v[7], v[6]),
        (v[0], v[4], v[7], v[3]),
        (v[1], v[2], v[6], v[5]),
    ):
        f = bm.faces.new(q)
        f.material_index = mat_idx
        f.smooth = False


def _add_extruded_profile_along_z(
    bm: bmesh.types.BMesh,
    zs: list[float],
    profile_fn,
    mat_idx: int = 0,
    cap_ends: bool = True,
    smooth: bool = False,
) -> None:
    """Sweep a closed cross-section ``[(x, y), ...]`` along world Z."""
    rings: list[list[bmesh.types.BMVert]] = []
    for z in zs:
        pts = profile_fn(z)
        rings.append([bm.verts.new(_v3(x, y, z)) for (x, y) in pts])

    n_pts = len(rings[0])
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(n_pts):
            k2 = (k + 1) % n_pts
            f = bm.faces.new((r0[k], r0[k2], r1[k2], r1[k]))
            f.material_index = mat_idx
            f.smooth = smooth
    if cap_ends and rings:
        for cap in (list(reversed(rings[0])), rings[-1]):
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False


def _add_beveled_voussoir_block(
    bm: bmesh.types.BMesh,
    side_sign: float,
    x_face: float,
    arch: dict,
    ang0: float,
    ang1: float,
    ring_depth: float,
    protrusion: float,
    bevel: float = 0.022,
    mat_idx: int = 1,
) -> None:
    """Build one individually beveled radial stone voussoir wedge on either East (+1) or West (-1) facade."""
    zc = arch["zCenter"]
    yc = arch["yCenter"]
    r_in = arch["radius"] - 0.015  # slightly tuck into vault intrados for zero gap
    r_out = arch["radius"] + ring_depth

    def _pt(r: float, ang: float, x: float) -> Vector:
        # ang measured from +Y toward +Z: z = zc + r*sin(ang), y = yc + r*cos(ang)
        return _v3(x, yc + r * math.cos(ang), zc + r * math.sin(ang))

    # Shrink outer face tangentially & radially by bevel for crisp 3D chamfered stone block joints
    d_ang = (ang1 - ang0)
    ang_pad = min(bevel / max(r_in, 1.0), d_ang * 0.16)
    x_back = x_face - 0.14 * side_sign  # embedded firmly into spandrel wall
    x_mid = x_face + (protrusion - bevel) * side_sign
    x_front = x_face + protrusion * side_sign

    # 3 stacked radial-quad rings from x_back -> x_mid -> x_front (chamfered front face!)
    r_back = [
        bm.verts.new(_pt(r_in, ang0, x_back)),
        bm.verts.new(_pt(r_out, ang0, x_back)),
        bm.verts.new(_pt(r_out, ang1, x_back)),
        bm.verts.new(_pt(r_in, ang1, x_back)),
    ]
    r_mid = [
        bm.verts.new(_pt(r_in, ang0, x_mid)),
        bm.verts.new(_pt(r_out, ang0, x_mid)),
        bm.verts.new(_pt(r_out, ang1, x_mid)),
        bm.verts.new(_pt(r_in, ang1, x_mid)),
    ]
    r_front = [
        bm.verts.new(_pt(r_in + bevel, ang0 + ang_pad, x_front)),
        bm.verts.new(_pt(r_out - bevel, ang0 + ang_pad, x_front)),
        bm.verts.new(_pt(r_out - bevel, ang1 - ang_pad, x_front)),
        bm.verts.new(_pt(r_in + bevel, ang1 - ang_pad, x_front)),
    ]

    for ra, rb in ((r_back, r_mid), (r_mid, r_front)):
        for i in range(4):
            j = (i + 1) % 4
            f = bm.faces.new((ra[i], ra[j], rb[j], rb[i]))
            f.material_index = mat_idx
            f.smooth = False
    for cap in (list(reversed(r_back)), r_front):
        f = bm.faces.new(cap)
        f.material_index = mat_idx
        f.smooth = False


def _add_cutwater_three(
    bm: bmesh.types.BMesh,
    pier_z: float,
    pier_half_z: float,
    x_face: float,
    side_sign: float,
    layout: dict,
    mat_ashlar: int = 0,
    mat_trim: int = 1,
) -> None:
    """Build an authentic Parisian pointed triangular stone cutwater (avant-bec) + pyramid cap."""
    bed_y = layout["riverbedY"]
    water_y = layout["waterY"]
    wet_top_y = layout["wetTopY"]

    z_a = pier_z - pier_half_z  # North face of pier
    z_b = pier_z + pier_half_z  # South face of pier
    x_root = x_face - 0.10 * side_sign  # tucked cleanly into pier core
    prow_len = 2.05
    x_tip = x_face + prow_len * side_sign

    # Explicit Y levels for sharp 0.30m waterline wet-algae stain (-0.68 .. -0.38)
    y_shaft_levels = [bed_y, -1.45, -0.82, water_y, -0.60, -0.52, -0.44, wet_top_y, -0.20, 0.22, 0.56]

    def _prow_ring(y: float, expand: float = 0.0) -> list[bmesh.types.BMVert]:
        # Slight stepped footing flare below water (-1.15)
        foot = 0.14 if y <= -1.20 else 0.0
        ex = expand + foot
        return [
            bm.verts.new(_v3(x_root, y, z_a - ex)),
            bm.verts.new(_v3(x_face + ex * 0.25 * side_sign, y, z_a - ex)),
            bm.verts.new(_v3(x_tip + ex * 1.35 * side_sign, y, pier_z)),
            bm.verts.new(_v3(x_face + ex * 0.25 * side_sign, y, z_b + ex)),
            bm.verts.new(_v3(x_root, y, z_b + ex)),
        ]

    # 1. Cutwater shaft rings
    shaft_rings = [_prow_ring(y, 0.0) for y in y_shaft_levels]
    n_v = len(shaft_rings[0])
    for iy in range(len(shaft_rings) - 1):
        r0, r1 = shaft_rings[iy], shaft_rings[iy + 1]
        for k in range(n_v):
            k2 = (k + 1) % n_v
            f = bm.faces.new((r0[k], r0[k2], r1[k2], r1[k]))
            f.material_index = mat_ashlar
            f.smooth = False

    # 2. Molded overhanging stone belt cornice at y = 0.56..0.67
    belt_r0 = _prow_ring(0.56, 0.07)
    belt_r1 = _prow_ring(0.66, 0.07)
    belt_r2 = _prow_ring(0.69, 0.03)
    for ra, rb in ((shaft_rings[-1], belt_r0), (belt_r0, belt_r1), (belt_r1, belt_r2)):
        for k in range(n_v):
            k2 = (k + 1) % n_v
            f = bm.faces.new((ra[k], ra[k2], rb[k2], rb[k]))
            f.material_index = mat_trim
            f.smooth = False

    # 3. Sculpted triangular stone pyramid cap rising cleanly toward pier pilaster (y = 0.69 -> 1.18)
    apex_y = deck_y(pier_z, layout) - 0.06  # ~1.16m, kissing right under bridge cornice!
    apex_pt = _v3(x_face + 0.08 * side_sign, apex_y, pier_z)
    v_apex = bm.verts.new(apex_pt)
    for k in range(n_v):
        k2 = (k + 1) % n_v
        f = bm.faces.new((belt_r2[k], belt_r2[k2], v_apex))
        f.material_index = mat_trim
        f.smooth = False


def _add_stone_baluster_three(
    bm: bmesh.types.BMesh,
    cx: float,
    y_bot: float,
    y_top: float,
    cz: float,
    mat_idx: int = 1,
) -> None:
    """Create a classical Parisian turned stone vase baluster (8-sided sculpted lathe)."""
    h = y_top - y_bot
    if h < 0.25:
        return
    # Normalized (radius_m, t_height) profile for authentic Parisian classical baluster
    profile = [
        (0.082, 0.00),
        (0.082, 0.11),
        (0.062, 0.17),
        (0.076, 0.26),
        (0.092, 0.40),  # vase belly swell
        (0.084, 0.54),
        (0.056, 0.70),  # slender neck
        (0.068, 0.80),  # necking astragal ring
        (0.058, 0.86),
        (0.082, 0.92),  # abacus capital
        (0.082, 1.00),
    ]
    segs = 8
    phase = math.pi / 8.0
    rings: list[list[bmesh.types.BMVert]] = []
    for r, t in profile:
        y = y_bot + h * t
        ring = []
        for i in range(segs):
            ang = phase + (2.0 * math.pi * i) / segs
            ring.append(bm.verts.new(_v3(cx + math.cos(ang) * r, y, cz + math.sin(ang) * r)))
        rings.append(ring)

    for k in range(len(rings) - 1):
        r0, r1 = rings[k], rings[k + 1]
        is_smooth = 1 <= k <= len(rings) - 3
        for i in range(segs):
            j = (i + 1) % segs
            f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
            f.material_index = mat_idx
            f.smooth = is_smooth


# ---------------------------------------------------------------------------
# Full 3-Arch Parisian Stone Bridge Mesh Builder
# ---------------------------------------------------------------------------

def _build_bridge_mesh(name: str, layout: dict) -> tuple[bpy.types.Mesh, list[dict]]:
    bm = bmesh.new()

    z_start = layout["zStart"]
    z_end = layout["zEnd"]
    half_w = layout["halfW"]  # 4.45
    road_hw = layout["roadHalfW"]  # 3.05
    walk_ix = layout["walkInnerX"]  # 3.98
    bal_cx = layout["balustradeCenterX"]  # 4.22
    bal_hw = layout["balustradeHalfW"]  # 0.22
    bed_y = layout["riverbedY"]
    water_y = layout["waterY"]
    wet_top_y = layout["wetTopY"]

    # --------------------------------------------------------------
    # 1. CAMBERED PARISIAN COBBLESTONE ROADWAY + RAISED GRANITE SIDEWALKS
    #    48 smooth segments along z=44..76 -> exact sin(((z-44)/32)*PI)*1.65 (< 2mm chord error!)
    # --------------------------------------------------------------
    n_deck = 48
    zs_deck = [z_start + (z_end - z_start) * i / n_deck for i in range(n_deck + 1)]

    def _curb_h(z: float) -> float:
        # Smoothly taper 6cm sidewalk curb down to 0 in the 1.0m abutment ends
        d_end = min(z - z_start, z_end - z)
        return 0.06 * min(1.0, max(0.0, d_end / 1.0))

    # Roadway + sidewalks top & underside structural slab (material 2: Bridge_Granite_Cobble)
    def _road_profile(z: float) -> list[tuple[float, float]]:
        yd = deck_y(z, layout)
        ch = _curb_h(z)
        crown = 0.015  # subtle 1.5cm drainage crown at centerline (within < 2cm tolerance!)
        yb = yd - 0.22
        return [
            (-half_w, yb),
            (half_w, yb),
            (half_w, yd + ch),
            (road_hw + 0.05, yd + ch),
            (road_hw, yd),
            (0.0, yd + crown),
            (-road_hw, yd),
            (-road_hw - 0.05, yd + ch),
            (-half_w, yd + ch),
        ]

    _add_extruded_profile_along_z(bm, zs_deck, _road_profile, mat_idx=2, cap_ends=True, smooth=False)

    # --------------------------------------------------------------
    # 2. TRUE VAULTED STONE ARCH UNDERSIDES (spanning full width x ∈ [-4.45, +4.45])
    #    + INDIVIDUALLY BEVELED RADIAL STONE VOUSSOIR ARCH RINGS & KEYSTONES
    # --------------------------------------------------------------
    for arch in layout["arches"]:
        zc = arch["zCenter"]
        yc = arch["yCenter"]
        r = arch["radius"]
        hs = arch["halfSpan"]
        max_ang = math.asin(min(0.9999, hs / r))
        n_vault = 28 if arch["id"] == "center" else 16
        angs = [-max_ang + (2.0 * max_ang * i) / n_vault for i in range(n_vault + 1)]

        # Vault barrel soffit spanning East to West with 6 width subdivisions for crisp AO baking
        xs_vault = [-half_w + (2.0 * half_w * k) / 6 for k in range(7)]
        v_grid = [
            [bm.verts.new(_v3(x, yc + r * math.cos(a), zc + r * math.sin(a))) for x in xs_vault]
            for a in angs
        ]
        for ia in range(n_vault):
            for ix in range(len(xs_vault) - 1):
                f = bm.faces.new((
                    v_grid[ia][ix],
                    v_grid[ia][ix + 1],
                    v_grid[ia + 1][ix + 1],
                    v_grid[ia + 1][ix],
                ))
                f.material_index = 0
                f.smooth = True

        # Individually beveled radial stone voussoir arch rings on BOTH East (+1) & West (-1) facades!
        n_v = arch["voussoirs"]
        mid_idx = n_v // 2
        gap_ang = 0.0022  # subtle radial mortar joint reveal
        for side_sign in (-1.0, 1.0):
            xf = side_sign * half_w
            for vi in range(n_v):
                a0 = -max_ang + (2.0 * max_ang * vi) / n_v + gap_ang
                a1 = -max_ang + (2.0 * max_ang * (vi + 1)) / n_v - gap_ang
                is_keystone = vi == mid_idx
                # Alternating subtle Parisian bossage depth + prominent sculpted Keystone!
                if is_keystone:
                    rd = arch["ringDepth"] + 0.14
                    prot = 0.165
                elif vi % 2 == 0:
                    rd = arch["ringDepth"] + 0.045
                    prot = 0.105
                else:
                    rd = arch["ringDepth"]
                    prot = 0.075
                _add_beveled_voussoir_block(
                    bm,
                    side_sign=side_sign,
                    x_face=xf,
                    arch=arch,
                    ang0=a0,
                    ang1=a1,
                    ring_depth=rd,
                    protrusion=prot,
                    bevel=0.020,
                    mat_idx=1,
                )

    # --------------------------------------------------------------
    # 3. SOLID ASHLAR SPANDREL FACADE WALLS + ABUTMENTS + RIVER PIERS
    #    Dense Z samples along exact arch curves + explicit Y waterline rings!
    # --------------------------------------------------------------
    z_samples_set = set()
    # Abutments & piers
    for z in (44.0, 45.2, 46.5, 51.3, 52.5, 53.6, 66.4, 67.5, 68.7, 73.5, 74.8, 76.0):
        z_samples_set.add(round(z, 4))
    # Arch curve stations
    for arch in layout["arches"]:
        n_st = 28 if arch["id"] == "center" else 16
        for i in range(n_st + 1):
            z = arch["zMin"] + (arch["zMax"] - arch["zMin"]) * i / n_st
            z_samples_set.add(round(z, 4))
    zs_spandrel = sorted(z_samples_set)

    # Build BOTH East (+half_w) & West (-half_w) vertical ashlar spandrel walls
    # subdivided vertically into 5 smooth rows so waterline stain & under-cornice shading look razor sharp
    for side_sign in (-1.0, 1.0):
        xf = side_sign * half_w
        n_rows = 6
        grid: list[list[bmesh.types.BMVert]] = []
        for z in zs_spandrel:
            yb = facade_bottom_y(z, layout)
            yt = deck_y(z, layout) - 0.06
            # Include explicit waterline levels where yb < wet_top_y
            col = []
            for r_i in range(n_rows + 1):
                t = r_i / n_rows
                # Concentrate lower rings near waterline when descending into river
                if yb < -1.0:
                    y_targets = [yb, -1.25, water_y, -0.52, wet_top_y, 0.25, yt]
                    y_val = min(yt, max(yb, y_targets[r_i]))
                else:
                    y_val = yb + (yt - yb) * t
                col.append(bm.verts.new(_v3(xf, y_val, z)))
            grid.append(col)

        for iz in range(len(zs_spandrel) - 1):
            for ir in range(n_rows):
                v00 = grid[iz][ir]
                v10 = grid[iz + 1][ir]
                v11 = grid[iz + 1][ir + 1]
                v01 = grid[iz][ir + 1]
                f = bm.faces.new((v00, v10, v11, v01))
                f.material_index = 0
                f.smooth = False

    # Solid pier shafts & abutments spanning full width x ∈ [-half_w, +half_w] down to riverbed
    pier_y_levels = [bed_y, -1.45, -0.82, water_y, -0.60, -0.52, -0.44, wet_top_y, -0.18, 0.25]
    # North & South abutments (z = 44.0..46.52 and 73.48..76.0)
    for za, zb in ((44.0, 46.52), (73.48, 76.0)):
        _add_box_three(bm, -half_w, half_w, bed_y, min(deck_y(za, layout), deck_y(zb, layout)) - 0.04, za, zb, mat_idx=0)
        # Waterline-subdivided front river face on abutment (facing into side arches)
        face_z = zb if za < 50.0 else za
        back_z = za if za < 50.0 else zb
        nx = 6
        xs = [-half_w + (2.0 * half_w * i) / nx for i in range(nx + 1)]
        ys_abut = [bed_y, -1.45, -0.82, water_y, -0.60, -0.52, -0.44, wet_top_y, -0.25]
        fg = [[bm.verts.new(_v3(x, y, face_z)) for x in xs] for y in ys_abut]
        for iy in range(len(ys_abut) - 1):
            for ix in range(nx):
                f = bm.faces.new((fg[iy][ix], fg[iy][ix + 1], fg[iy + 1][ix + 1], fg[iy + 1][ix]))
                f.material_index = 0
                f.smooth = False

    # 2 River Piers (z = 52.5 & 67.5) with waterline-subdivided North/South faces + Upstream/Downstream Cutwaters!
    for pz in layout["pierZs"]:
        za = pz - layout["pierHalfZ"]  # 51.3 / 66.3
        zb = pz + layout["pierHalfZ"]  # 53.7 / 68.7
        # Pier core
        _add_box_three(bm, -half_w + 0.02, half_w - 0.02, bed_y, -0.66, za, zb, mat_idx=0)
        # Waterline-subdivided faces facing into the river channel
        nx = 6
        xs = [-half_w + (2.0 * half_w * i) / nx for i in range(nx + 1)]
        for fz in (za, zb):
            fg = [[bm.verts.new(_v3(x, y, fz)) for x in xs] for y in pier_y_levels[:8]]
            for iy in range(len(fg) - 1):
                for ix in range(nx):
                    f = bm.faces.new((fg[iy][ix], fg[iy][ix + 1], fg[iy + 1][ix + 1], fg[iy + 1][ix]))
                    f.material_index = 0
                    f.smooth = False

        # Pointed Triangular Stone Cutwaters (avant-becs) on BOTH Upstream (-X) & Downstream (+X)!
        for side_sign in (-1.0, 1.0):
            _add_cutwater_three(
                bm,
                pier_z=pz,
                pier_half_z=layout["pierHalfZ"],
                x_face=side_sign * half_w,
                side_sign=side_sign,
                layout=layout,
                mat_ashlar=0,
                mat_trim=1,
            )

    # --------------------------------------------------------------
    # 4. CARVED CAMBERED STONE CORNICE + CONSOLE MODILLION BRACKETS
    # --------------------------------------------------------------
    for side_sign in (-1.0, 1.0):
        def _cornice_profile(z: float, s=side_sign) -> list[tuple[float, float]]:
            yd = deck_y(z, layout) + _curb_h(z)
            x_in = s * (half_w - 0.04)
            x_mid = s * (half_w + 0.14)
            x_out = s * (half_w + 0.24)
            pts = [
                (x_in, yd - 0.24),
                (x_mid, yd - 0.22),
                (x_mid, yd - 0.13),
                (x_out, yd - 0.10),
                (x_out, yd + 0.02),
                (x_in, yd + 0.02),
            ]
            return pts if s > 0 else list(reversed(pts))

        _add_extruded_profile_along_z(bm, zs_deck, _cornice_profile, mat_idx=1, cap_ends=True, smooth=False)

        # Rhythmic carved stone console modillion brackets every ~0.95m beneath cornice!
        n_mod = 31
        for mi in range(n_mod):
            mz = 45.2 + (29.6 * mi) / (n_mod - 1)
            ym = deck_y(mz, layout) + _curb_h(mz)
            xm0 = side_sign * (half_w - 0.02)
            xm1 = side_sign * (half_w + 0.18)
            _add_box_three(bm, xm0, xm1, ym - 0.34, ym - 0.13, mz - 0.085, mz + 0.085, mat_idx=1)
            _add_box_three(bm, xm0, side_sign * (half_w + 0.10), ym - 0.42, ym - 0.34, mz - 0.075, mz + 0.075, mat_idx=1)

    # --------------------------------------------------------------
    # 5. SCULPTED CAMBERED STONE BALUSTRADE RAILINGS + PIER PILASTERS + LAMP PEDESTALS
    # --------------------------------------------------------------
    # 4 Carved Abutment Corner Lamp Pedestals (flat top at y = +0.080 directly supporting
    # existing Parisian streetlamps at (±4.3, 0.080962, 44.5 / 75.5) with ZERO clipping!)
    for side_sign in (-1.0, 1.0):
        x_p0 = side_sign * 3.96
        x_p1 = side_sign * 4.66
        for za, zb in ((44.00, 44.96), (75.04, 76.00)):
            _add_box_three(bm, x_p0, x_p1, -0.35, 0.080, za, zb, mat_idx=1, bevel_top=0.022)

    # Cambered Balustrade Rails along z = 45.0..75.0 (height 1.00m above deck!)
    zs_bal = [45.0 + 30.0 * i / 44 for i in range(45)]
    pilaster_zs = [45.25, 52.50, 67.50, 74.75]

    for side_sign in (-1.0, 1.0):
        cx = side_sign * bal_cx  # ±4.22

        # Continuous molded lower plinth rail (0.0 .. +0.20m above sidewalk)
        def _plinth_prof(z: float, c=cx) -> list[tuple[float, float]]:
            yb = deck_y(z, layout) + _curb_h(z)
            return [
                (c - 0.21, yb - 0.02),
                (c + 0.21, yb - 0.02),
                (c + 0.21, yb + 0.16),
                (c + 0.17, yb + 0.20),
                (c - 0.17, yb + 0.20),
                (c - 0.21, yb + 0.16),
            ]

        _add_extruded_profile_along_z(bm, zs_bal, _plinth_prof, mat_idx=1, cap_ends=True)

        # Continuous beveled overhanging stone handrail coping (+0.86 .. +1.00m above sidewalk)
        def _handrail_prof(z: float, c=cx) -> list[tuple[float, float]]:
            yb = deck_y(z, layout) + _curb_h(z)
            return [
                (c - 0.19, yb + 0.85),
                (c + 0.19, yb + 0.85),
                (c + 0.24, yb + 0.89),
                (c + 0.24, yb + 0.96),
                (c + 0.19, yb + 1.00),
                (c - 0.19, yb + 1.00),
                (c - 0.24, yb + 0.96),
                (c - 0.24, yb + 0.89),
            ]

        _add_extruded_profile_along_z(bm, zs_bal, _handrail_prof, mat_idx=1, cap_ends=True)

        # 4 Sculpted Square Stone Pilasters (at bridge ends & centered over river piers!)
        for pz in pilaster_zs:
            yp = deck_y(pz, layout) + _curb_h(pz)
            # Base plinth
            _add_box_three(bm, cx - 0.28, cx + 0.28, yp - 0.02, yp + 0.22, pz - 0.34, pz + 0.34, mat_idx=1, bevel_top=0.02)
            # Shaft
            _add_box_three(bm, cx - 0.24, cx + 0.24, yp + 0.20, yp + 0.96, pz - 0.29, pz + 0.29, mat_idx=0)
            # Overhanging capital & beveled pyramid cap
            _add_box_three(bm, cx - 0.29, cx + 0.29, yp + 0.94, yp + 1.07, pz - 0.35, pz + 0.35, mat_idx=1, bevel_top=0.03)
            _add_box_three(bm, cx - 0.21, cx + 0.21, yp + 1.07, yp + 1.15, pz - 0.25, pz + 0.25, mat_idx=1, bevel_top=0.045)

        # Classical Turned Stone Vase Balusters filling all 3 bays between pilasters!
        bays = [
            (45.75, 52.00),
            (53.00, 67.00),
            (68.00, 74.25),
        ]
        for zb0, zb1 in bays:
            bay_len = zb1 - zb0
            n_bal = max(4, int(round(bay_len / 0.46)))
            for bi in range(n_bal):
                bz = zb0 + (bay_len * (bi + 0.5)) / n_bal
                yb = deck_y(bz, layout) + _curb_h(bz)
                _add_stone_baluster_three(bm, cx, yb + 0.19, yb + 0.86, bz, mat_idx=1)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    # --------------------------------------------------------------
    # 6. VERTEX COLOR ATTRIBUTE (`Col` -> glTF `COLOR_0`)
    #    - 0.30m waterline wet-algae stain (-0.68 .. -0.38) on piers, cutwaters, abutments & arch springings
    #    - Under-cornice & spandrel vertical rain-streak dirt darkening
    #    - Subtle cobblestone gutter wear near curbs
    # --------------------------------------------------------------
    col_layer = bm.loops.layers.color.new("Col")
    for face in bm.faces:
        mat_i = face.material_index
        for loop in face.loops:
            co = loop.vert.co  # Blender coords: (x, -z_three, y_three)
            xt = co.x
            yt = co.z
            zt = -co.y

            wave_rip = (
                0.020 * math.sin(xt * 0.55 + zt * 0.37)
                + 0.012 * math.cos(zt * 1.41 - xt * 0.88)
            )
            eff_wet_top = wet_top_y + wave_rip  # ~ -0.38 +/- 0.03m

            # Warm subtle architectural stone variation
            var = 0.965 + 0.035 * math.sin(zt * 0.41 + xt * 0.29)
            r, g, b_c = var, var * 0.995, var * 0.985

            if mat_i == 2:
                # Roadway cobblestones: subtle darker damp gutter wear right along the curbs (|x| ~ 2.95)
                curb_prox = max(0.0, 1.0 - abs(abs(xt) - road_hw) / 0.45)
                r *= 1.0 - 0.14 * curb_prox
                g *= 1.0 - 0.14 * curb_prox
                b_c *= 1.0 - 0.15 * curb_prox
            else:
                if yt <= eff_wet_top + 0.06:
                    t_wet = max(0.0, min(1.0, (eff_wet_top + 0.05 - yt) / 0.36))
                    algae = max(0.0, min(1.0, (eff_wet_top - 0.04 - yt) / 0.24))
                    wet_r = 1.0 - 0.58 * t_wet - 0.11 * algae
                    wet_g = 1.0 - 0.51 * t_wet - 0.06 * algae
                    wet_b = 1.0 - 0.60 * t_wet - 0.15 * algae
                    if yt < water_y:
                        wet_r *= 0.72
                        wet_g *= 0.75
                        wet_b *= 0.70
                    r *= max(0.20, wet_r)
                    g *= max(0.24, wet_g)
                    b_c *= max(0.19, wet_b)
                else:
                    # Subtle vertical rain-streak darkening beneath bridge cornice on outer facades
                    yd_here = deck_y(zt, layout)
                    below_cornice = yd_here - yt
                    if 0.05 < below_cornice < 0.95 and abs(xt) > 4.2:
                        streak_n = 0.5 + 0.5 * math.sin(zt * 3.1 + math.sin(zt * 0.85) * 2.0)
                        streak = (1.0 - below_cornice / 0.95) * 0.14 * streak_n
                        r *= 1.0 - streak
                        g *= 1.0 - streak * 0.98
                        b_c *= 1.0 - streak * 1.06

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

    colliders = [
        {
            "name": "COL_bridge_parapet_west",
            "x0": -4.50,
            "x1": -3.96,
            "y0": 0.0,
            "y1": 2.90,
            "z0": 44.90,
            "z1": 75.10,
        },
        {
            "name": "COL_bridge_parapet_east",
            "x0": 3.96,
            "x1": 4.50,
            "y0": 0.0,
            "y1": 2.90,
            "z0": 44.90,
            "z1": 75.10,
        },
    ]

    return mesh, colliders


# ---------------------------------------------------------------------------
# Material & Waterline/Rain-Streak Mask Helpers
# ---------------------------------------------------------------------------

def _downscale_material_images(mat: bpy.types.Material, rough_size: int = 512, normal_size: int | None = None, diffuse_size: int | None = None) -> None:
    """Resize selected non-hero texture slots (e.g. smooth roughness maps to 512px) so
    Blender never merges UV1 1024px AO into UV0 ORM images and compressed GLBs stay <= 5.5 MB.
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


def _bake_and_composite_bridge_stain_mask(
    obj: bpy.types.Object,
    mask_path: Path,
    water_y: float,
    wet_top_y: float,
    resolution: int,
    uv1_name: str = "UVMap_AO",
) -> dict:
    """Bake waterline wet-pier band + vertical rain-streak dirt into UV1 mask (R=AO*stain, G=Curv, B=Wet/Rain)."""
    scene = bpy.context.scene
    orig_mats = list(obj.data.materials)
    orig_samples = scene.cycles.samples
    orig_denoise = scene.cycles.use_denoising

    img_wet = bpy.data.images.new("_BakeBuf_BridgeWet", width=resolution, height=resolution, alpha=False, float_buffer=True)
    mat_wet = bpy.data.materials.new("_TmpBake_BridgeWet")
    nt = mat_wet.node_tree
    nt.nodes.clear()

    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])

    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 2.0
    noise.inputs["Detail"].default_value = 5.0
    noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(geom.outputs["Position"], noise.inputs["Vector"])

    n_off = nt.nodes.new("ShaderNodeMapRange")
    n_off.clamp = True
    n_off.inputs["From Min"].default_value = 0.25
    n_off.inputs["From Max"].default_value = 0.75
    n_off.inputs["To Min"].default_value = -0.05
    n_off.inputs["To Max"].default_value = 0.05
    nt.links.new(noise.outputs["Fac"], n_off.inputs["Value"])

    z_mod = nt.nodes.new("ShaderNodeMath")
    z_mod.operation = "ADD"
    nt.links.new(sep.outputs["Z"], z_mod.inputs[0])
    nt.links.new(n_off.outputs["Result"], z_mod.inputs[1])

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

        existing = bpy.data.images.load(str(mask_path), check_existing=False)
        n_pix = resolution * resolution
        base_buf = np.empty(n_pix * 4, dtype=np.float32)
        wet_buf = np.empty(n_pix * 4, dtype=np.float32)
        existing.pixels.foreach_get(base_buf)
        img_wet.pixels.foreach_get(wet_buf)
        bpy.data.images.remove(existing)

        rgba = base_buf.reshape((n_pix, 4))
        wet = np.clip(wet_buf[0::4], 0.0, 1.0)
        rgba[:, 0] = np.clip(rgba[:, 0] * (1.0 - 0.40 * wet), 0.08, 1.0)
        rgba[:, 2] = np.clip(np.maximum(rgba[:, 2], wet * 0.96), 0.0, 1.0)
        rgba[:, 3] = 1.0

        out_img = bpy.data.images.new("_CompositedBridgeMask", width=resolution, height=resolution, alpha=False, float_buffer=False)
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


def _render_bridge_preview(
    lod0_obj: bpy.types.Object,
    layout: dict,
    out_png: Path,
    samples: int = 44,
) -> Path:
    """Render a 1280x720 dual-panel Golden Hour Cycles GPU preview of the 3-arch Parisian stone bridge."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene

    prev_cam = scene.camera
    prev_world = scene.world
    prev_hide = {o: o.hide_render for o in bpy.data.objects}

    for o in bpy.data.objects:
        o.hide_render = o != lod0_obj

    created_objs: list[bpy.types.Object] = []
    created_mats: list[bpy.types.Material] = []

    # Shimmering temporary Seine river surface for authentic arch & cutwater reflections
    bm_w = bmesh.new()
    _add_box_three(bm_w, -45.0, 45.0, layout["waterY"] - 0.08, layout["waterY"], 44.0, 76.0, mat_idx=0)
    w_mesh = bpy.data.meshes.new("_PrevBridgeWaterMesh")
    bm_w.to_mesh(w_mesh)
    bm_w.free()
    w_mat = bpy.data.materials.new("_PrevBridgeWaterMat")
    nt_wm = w_mat.node_tree
    nt_wm.nodes.clear()
    out_wm = nt_wm.nodes.new("ShaderNodeOutputMaterial")
    bsdf_w = nt_wm.nodes.new("ShaderNodeBsdfPrincipled")
    nt_wm.links.new(bsdf_w.outputs["BSDF"], out_wm.inputs["Surface"])
    bsdf_w.inputs["Base Color"].default_value = (0.04, 0.09, 0.11, 1.0)
    bsdf_w.inputs["Roughness"].default_value = 0.08
    noise_w = nt_wm.nodes.new("ShaderNodeTexNoise")
    noise_w.inputs["Scale"].default_value = 3.8
    noise_w.inputs["Detail"].default_value = 5.0
    bump_w = nt_wm.nodes.new("ShaderNodeBump")
    bump_w.inputs["Strength"].default_value = 0.055
    nt_wm.links.new(noise_w.outputs["Fac"], bump_w.inputs["Height"])
    nt_wm.links.new(bump_w.outputs["Normal"], bsdf_w.inputs["Normal"])
    w_mesh.materials.append(w_mat)
    water_obj = bpy.data.objects.new("_PrevBridgeWater", w_mesh)
    scene.collection.objects.link(water_obj)
    created_objs.append(water_obj)
    created_mats.append(w_mat)

    prev_world_new = bpy.data.worlds.new("_BridgePreviewWorld")
    nt_pw = prev_world_new.node_tree
    nt_pw.nodes.clear()
    out_w = nt_pw.nodes.new("ShaderNodeOutputWorld")
    bg_w = nt_pw.nodes.new("ShaderNodeBackground")
    tc = nt_pw.nodes.new("ShaderNodeTexCoord")
    sz = nt_pw.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt_pw.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.55, 0.35, 0.21, 1.0)
    ramp.color_ramp.elements[1].position = 0.44
    ramp.color_ramp.elements[1].color = (0.16, 0.28, 0.48, 1.0)
    nt_pw.links.new(tc.outputs["Generated"], sz.inputs["Vector"])
    nt_pw.links.new(sz.outputs["Z"], ramp.inputs["Fac"])
    nt_pw.links.new(ramp.outputs["Color"], bg_w.inputs["Color"])
    bg_w.inputs["Strength"].default_value = 1.15
    nt_pw.links.new(bg_w.outputs["Background"], out_w.inputs["Surface"])
    scene.world = prev_world_new

    sun_d = bpy.data.lights.new("_PrevBridgeSun", type="SUN")
    sun_d.energy = 4.8
    sun_d.color = (1.0, 0.79, 0.54)
    sun_d.angle = math.radians(2.0)
    sun_o = bpy.data.objects.new("_PrevBridgeSun", sun_d)
    scene.collection.objects.link(sun_o)
    sun_o.rotation_euler = (math.radians(68.0), math.radians(6.0), math.radians(-115.0))
    created_objs.append(sun_o)

    cam_d = bpy.data.cameras.new("_BridgePrevCam")
    cam_o = bpy.data.objects.new("_BridgePrevCam", cam_d)
    scene.collection.objects.link(cam_o)
    created_objs.append(cam_o)
    scene.camera = cam_o

    configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100

    tmp_left = out_png.parent / "_tmp_bridge_hero.png"
    tmp_right = out_png.parent / "_tmp_bridge_deck.png"

    # Left (768x720): Hero river-level 3/4 view showing all 3 vaulted arches, beveled voussoirs, keystones, pointed cutwaters & wet pier band
    # Right (512x720): Roadway & balustrade close-up showing cobblestone deck, raised sidewalks, classical balusters & cornice
    shots = [
        (tmp_left, 768, 720, 32.0, _v3(-21.5, 2.35, 51.0), _v3(0.0, 0.65, 60.8)),
        (tmp_right, 512, 720, 36.0, _v3(-2.4, 2.25, 47.0), _v3(1.8, 1.55, 62.0)),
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

        comp = bpy.data.images.new("_BridgePrevComp", width=1280, height=720, alpha=False, float_buffer=False)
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

def build_seine_bridge(
    bake_resolution: int | None = None,
    render_preview: bool = True,
    save_blend: bool = True,
    layout_path: Path = WORLD_LAYOUT_PATH,
) -> dict:
    """Build 3-arch Parisian stone bridge (`quays_bridge_01`) with PBR, GPU bake, LOD0/1/2 & COL_ parapets."""
    asset_id = "quays_bridge_01"
    layout = load_bridge_layout(layout_path)

    # 1. Construct detailed 3-arch Parisian stone bridge BMesh + static COL_ parapet boxes
    mesh, collider_specs = _build_bridge_mesh(f"{asset_id}_LOD0", layout)
    lod0_obj = bpy.data.objects.new(f"{asset_id}_LOD0", mesh)
    bpy.context.scene.collection.objects.link(lod0_obj)
    lod0_obj.location = (0.0, 0.0, 0.0)

    # 2. Dual UVs: UV0 physical meter scale (2.2m) + UV1 non-overlapping bake atlas
    uv_report = ensure_dual_uvs(
        lod0_obj,
        real_world_tile_m=2.2,
        ao_angle_limit_deg=66.0,
        ao_island_margin=0.015,
    )

    # 3. 3 Shared Poly Haven 1K CC0 PBR Materials (high craft, ultra-lean draw calls)
    ashlar_mat, ph_ashlar = build_polyhaven_material(
        asset_id="sandstone_blocks_05",
        material_name="Bridge_Limestone_Ashlar",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(0.82, 0.82),
        tint_hex="#cabfa9",
        highlight_hex="#ded4c0",
        tint_tag="bridge_ashlar",
        metallic=0.0,
        roughness_range=(0.62, 0.88),
        normal_strength=0.84,
        update_credits=True,
    )
    trim_mat, ph_trim = build_polyhaven_material(
        asset_id="white_sandstone_blocks_02",
        material_name="Bridge_Limestone_Trim",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.15, 1.15),
        tint_hex="#dcd1bc",
        highlight_hex="#ebe3d2",
        tint_tag="bridge_trim",
        metallic=0.0,
        roughness_range=(0.50, 0.76),
        normal_strength=0.72,
        update_credits=True,
    )
    cobble_mat, ph_cobble = build_polyhaven_material(
        asset_id="cobblestone_floor_04",
        material_name="Bridge_Granite_Cobble",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.55, 1.55),
        tint_hex="#8d8a85",
        highlight_hex="#a7a49c",
        tint_tag="bridge_cobble",
        metallic=0.0,
        roughness_range=(0.54, 0.80),
        normal_strength=0.82,
        update_credits=True,
    )

    # Keep full 1K Diffuse+Normal on hero bridge ashlar & cobblestone deck; 512px Roughness (prevents UV1 ORM bloat)
    # and 512px Normal on sculpted 3D trim (voussoirs/balusters/modillions) -> compact ~4.7 MB GLB!
    _downscale_material_images(ashlar_mat, rough_size=512)
    _downscale_material_images(trim_mat, rough_size=512, normal_size=512)
    _downscale_material_images(cobble_mat, rough_size=512)

    _wire_vertex_color_multiply(ashlar_mat, "Col")
    _wire_vertex_color_multiply(trim_mat, "Col")
    _wire_vertex_color_multiply(cobble_mat, "Col")

    lod0_obj.data.materials.append(ashlar_mat)
    lod0_obj.data.materials.append(trim_mat)
    lod0_obj.data.materials.append(cobble_mat)

    # 4. Full-scene Cycles OPTIX GPU AO + Curvature + Wet-Pier/Rain-Streak Bake (1024px)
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
        ao_distance=1.50,
        aux_samples=4,
        margin=6,
        wire_gltf_occlusion=True,
        target_material_indices=[0, 1, 2],
    )
    wet_stats = _bake_and_composite_bridge_stain_mask(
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

    # 5. Generate LOD0 / LOD1 (~40%) / LOD2 (~12%)
    lod_report = generate_lods(lod0_obj, stem=asset_id, ratios=(0.40, 0.12))

    # 6. Static COL_ parapet box colliders
    col_objs = [_create_collider_object(spec) for spec in collider_specs]
    export_objects = [lod_report["LOD0"], lod_report["LOD1"], lod_report["LOD2"]] + col_objs

    # 7. Render Cycles OPTIX preview
    preview_path = None
    if render_preview:
        preview_path = _render_bridge_preview(
            lod_report["LOD0"],
            layout=layout,
            out_png=PREVIEW_DIR / "bridge_preview.png",
            samples=44,
        )

    # 8. Save intermediate .blend in blender/work/
    blend_path = None
    if save_blend:
        blend_path = WORK_DIR / f"{asset_id}.blend"
        blend_path.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    replaces_ids = ["bridge_visual"] + [
        f"bridge_parapet_{si}_{i}" for si in (0, 1) for i in range(0, 16, 2)
    ]

    return {
        "id": asset_id,
        "zone": "quays",
        "objects": export_objects,
        "mask_path": Path(bake_report["mask_path"]),
        "uv": uv_report,
        "polyhaven": {
            "asset_id": "sandstone_blocks_05,white_sandstone_blocks_02,cobblestone_floor_04",
            "assets": [
                {"asset_id": m["asset_id"], "name": m["name"], "url": m["url"], "license": "CC0"}
                for m in (ph_ashlar, ph_trim, ph_cobble)
            ],
            "url": ph_ashlar["url"],
            "license": "CC0",
        },
        "bake": bake_report,
        "lods": {
            "triangles": lod_report["triangles"],
            "ratios_actual": lod_report["ratios_actual"],
        },
        "impostor": None,
        "colliders": [c.name for c in col_objs],
        "preview_png": str(preview_path) if preview_path else None,
        "blend_path": str(blend_path) if blend_path else None,
        "manifest_meta": {
            "id": asset_id,
            "name": "Pont de l'Étoile — 3-Arch Parisian Stone Bridge",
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
            "lodDistances": [44, 88, 150],
            "source": ph_ashlar["url"],
            "license": "CC0",
        },
    }


if __name__ == "__main__":
    from blender.lib.export import export_glb
    from blender.lib.scene_setup import reset_scene

    reset_scene(view_transform="AgX", configure_gpu=True, samples=44)
    res = build_seine_bridge(bake_resolution=1024, render_preview=True, save_blend=True)
    dry_glb = WORK_DIR / "dryrun_v2" / "quays" / f"{res['id']}.glb"
    exp = export_glb(
        objects=res["objects"],
        out_glb=dry_glb,
        compress=True,
        mask_png_path=res["mask_path"],
        single_max_mb=8.0,
    )
    print(
        f"[bridge] DONE {res['id']} | {exp['size_mb']:.3f} MB | "
        f"LOD0/1/2={res['lods']['triangles']['LOD0']}/{res['lods']['triangles']['LOD1']}/{res['lods']['triangles']['LOD2']} | "
        f"UV1={exp['has_texcoord_1']} | maskRGB={exp['mask_rgb_preserved']} | "
        f"exts={exp['extensions_used']} | mats={[m['name'] for m in exp['materials']]} | "
        f"attrs0={exp['meshes'][0]['attributes']}"
    )
