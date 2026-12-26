"""Parisian Bouquinistes Bookstalls (`props_bouquinistes_01`) & Street Benches (`props_benches_01`).

Reads quay parapet coordinates, Point Zéro, lamps, and trees from ``blender/data/world_layout.json``
(via ``quays.load_seine_layout``) so every prop sits cleanly on the upper quay stone parapets and
promenades with zero overlap against stairs, bridge, lamps, trees, chests, waypoints, or spawn.

Deliverables returned by ``build_street_props(...)``:
  1. ``props_bouquinistes_01``: 4 groups (10 iconic Morris-green painted wooden Bouquiniste boxes)
     mounted atop the North & South upper quay stone parapets with forged-iron saddle clamps,
     strap hinges, angled hinged lids (mix of closed padlocked boxes with hasps & brass/iron
     padlocks and propped-open display boxes with stay rods, vintage Parisian hardcover rows,
     and mounted antique prints inside!). Only 3 shared PBR materials!
  2. ``props_benches_01``: 10 authentic Parisian Davioud-style cast-iron & curved wood slat park
     benches along the North/South upper quay promenades and Parvis perimeter + ``COL_`` boxes.
     Only 2 shared PBR materials!
  - Cycles OPTIX GPU AO + edge-wear + dirt bake on UV1, LOD0 / LOD1 / LOD2, and combined studio
    preview ``blender/work/previews/street_props_preview.png``.
"""

from __future__ import annotations

import json
import math
import random
import sys
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Vector

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from blender.builders.quays import load_seine_layout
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
# Transform & BMesh Helpers (Local +Y up, +Z front -> World Three.js -> Blender)
# ---------------------------------------------------------------------------

def _local_to_blender(
    lx: float,
    ly: float,
    lz: float,
    origin_three: tuple[float, float, float],
    yaw_rad: float,
) -> Vector:
    """Transform a local prop point (Three.js +Y up, +Z front) by yaw around +Y and world position into Blender."""
    cy, sy = math.cos(yaw_rad), math.sin(yaw_rad)
    wx = origin_three[0] + lx * cy + lz * sy
    wy = origin_three[1] + ly
    wz = origin_three[2] - lx * sy + lz * cy
    return Vector(three_to_blender(wx, wy, wz))


def _add_local_box(
    bm: bmesh.types.BMesh,
    x0: float,
    x1: float,
    y0: float,
    y1: float,
    z0: float,
    z1: float,
    origin: tuple[float, float, float],
    yaw: float,
    mat_idx: int = 0,
    color: tuple[float, float, float] = (1.0, 1.0, 1.0),
    col_layer=None,
    tilt_x_rad: float = 0.0,
    pivot_yz: tuple[float, float] = (0.0, 0.0),
    tilt_z_rad: float = 0.0,
    pivot_xy: tuple[float, float] = (0.0, 0.0),
    bevel: float = 0.0,
) -> None:
    """Add an oriented box (optional X-pitch for lids/backrests & Z-roll for leaning books) with vertex color."""
    xa, xb = (x0, x1) if x0 <= x1 else (x1, x0)
    ya, yb = (y0, y1) if y0 <= y1 else (y1, y0)
    za, zb = (z0, z1) if z0 <= z1 else (z1, z0)
    if (xb - xa) < 1e-5 or (yb - ya) < 1e-5 or (zb - za) < 1e-5:
        return

    cx_t, sx_t = math.cos(tilt_x_rad), math.sin(tilt_x_rad)
    cz_t, sz_t = math.cos(tilt_z_rad), math.sin(tilt_z_rad)
    py_p, pz_p = pivot_yz
    px_r, py_r = pivot_xy

    def _xform(x: float, y: float, z: float) -> Vector:
        # Optional roll in XY plane around pivot_xy (for leaning books)
        if abs(tilt_z_rad) > 1e-6:
            dx, dy = x - px_r, y - py_r
            x = px_r + dx * cz_t - dy * sz_t
            y = py_r + dx * sz_t + dy * cz_t
        # Optional pitch in YZ plane around pivot_yz (for angled lids & reclined bench slats)
        if abs(tilt_x_rad) > 1e-6:
            dy, dz = y - py_p, z - pz_p
            y = py_p + dy * cx_t - dz * sx_t
            z = pz_p + dy * sx_t + dz * cx_t
        return _local_to_blender(x, y, z, origin, yaw)

    rgba = (color[0], color[1], color[2], 1.0)
    faces: list[bmesh.types.BMFace] = []

    if bevel > 1e-4 and (xb - xa) > bevel * 2.5 and (yb - ya) > bevel * 2.5 and (zb - za) > bevel * 2.5:
        ym = yb - bevel
        b_ring = [bm.verts.new(_xform(xa, ya, za)), bm.verts.new(_xform(xb, ya, za)), bm.verts.new(_xform(xb, ya, zb)), bm.verts.new(_xform(xa, ya, zb))]
        m_ring = [bm.verts.new(_xform(xa, ym, za)), bm.verts.new(_xform(xb, ym, za)), bm.verts.new(_xform(xb, ym, zb)), bm.verts.new(_xform(xa, ym, zb))]
        t_ring = [
            bm.verts.new(_xform(xa + bevel, yb, za + bevel)),
            bm.verts.new(_xform(xb - bevel, yb, za + bevel)),
            bm.verts.new(_xform(xb - bevel, yb, zb - bevel)),
            bm.verts.new(_xform(xa + bevel, yb, zb - bevel)),
        ]
        for r0, r1 in ((b_ring, m_ring), (m_ring, t_ring)):
            for i in range(4):
                j = (i + 1) % 4
                f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
                f.material_index = mat_idx
                f.smooth = False
                faces.append(f)
        for cap in (list(reversed(b_ring)), t_ring):
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False
            faces.append(f)
    else:
        v = [
            bm.verts.new(_xform(xa, ya, za)),
            bm.verts.new(_xform(xb, ya, za)),
            bm.verts.new(_xform(xb, ya, zb)),
            bm.verts.new(_xform(xa, ya, zb)),
            bm.verts.new(_xform(xa, yb, za)),
            bm.verts.new(_xform(xb, yb, za)),
            bm.verts.new(_xform(xb, yb, zb)),
            bm.verts.new(_xform(xa, yb, zb)),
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
            faces.append(f)

    if col_layer is not None:
        for f in faces:
            for loop in f.loops:
                loop[col_layer] = rgba


def _add_local_cyl(
    bm: bmesh.types.BMesh,
    p0_loc: tuple[float, float, float],
    p1_loc: tuple[float, float, float],
    r0: float,
    r1: float,
    origin: tuple[float, float, float],
    yaw: float,
    segments: int = 8,
    mat_idx: int = 1,
    color: tuple[float, float, float] = (1.0, 1.0, 1.0),
    col_layer=None,
    smooth: bool = True,
) -> None:
    p0 = _local_to_blender(*p0_loc, origin, yaw)
    p1 = _local_to_blender(*p1_loc, origin, yaw)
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
        d = u * math.cos(ang) + v * math.sin(ang)
        ring0.append(bm.verts.new(p0 + d * r0))
        ring1.append(bm.verts.new(p1 + d * r1))

    rgba = (color[0], color[1], color[2], 1.0)
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        f = bm.faces.new((ring0[i], ring0[j], ring1[j], ring1[i]))
        f.material_index = mat_idx
        f.smooth = smooth
        faces.append(f)
    for cap in (list(reversed(ring0)), ring1):
        f = bm.faces.new(cap)
        f.material_index = mat_idx
        f.smooth = False
        faces.append(f)

    if col_layer is not None:
        for f in faces:
            for loop in f.loops:
                loop[col_layer] = rgba


def _add_local_swept_ribbon(
    bm: bmesh.types.BMesh,
    points_yz: list[tuple[float, float]],
    x_center: float,
    half_thick_x: float,
    half_width_inplane: float,
    origin: tuple[float, float, float],
    yaw: float,
    mat_idx: int = 0,
    color: tuple[float, float, float] = (1.0, 1.0, 1.0),
    col_layer=None,
) -> None:
    """Sweep a flat forged cast-iron rectangular strap along a 2D curve in the local YZ plane (for Parisian bench scrolls!)."""
    if len(points_yz) < 2:
        return
    n = len(points_yz)
    rings: list[list[bmesh.types.BMVert]] = []
    for i, (y, z) in enumerate(points_yz):
        if i == 0:
            dy, dz = points_yz[1][0] - y, points_yz[1][1] - z
        elif i == n - 1:
            dy, dz = y - points_yz[-2][0], z - points_yz[-2][1]
        else:
            dy, dz = points_yz[i + 1][0] - points_yz[i - 1][0], points_yz[i + 1][1] - points_yz[i - 1][1]
        ln = math.hypot(dy, dz) + 1e-6
        ny, nz = -dz / ln, dy / ln
        pts = [
            (x_center - half_thick_x, y - ny * half_width_inplane, z - nz * half_width_inplane),
            (x_center + half_thick_x, y - ny * half_width_inplane, z - nz * half_width_inplane),
            (x_center + half_thick_x, y + ny * half_width_inplane, z + nz * half_width_inplane),
            (x_center - half_thick_x, y + ny * half_width_inplane, z + nz * half_width_inplane),
        ]
        rings.append([bm.verts.new(_local_to_blender(*p, origin, yaw)) for p in pts])

    rgba = (color[0], color[1], color[2], 1.0)
    faces = []
    for i in range(n - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(4):
            k2 = (k + 1) % 4
            f = bm.faces.new((r0[k], r0[k2], r1[k2], r1[k]))
            f.material_index = mat_idx
            f.smooth = False
            faces.append(f)
    for cap in (list(reversed(rings[0])), rings[-1]):
        f = bm.faces.new(cap)
        f.material_index = mat_idx
        f.smooth = False
        faces.append(f)

    if col_layer is not None:
        for f in faces:
            for loop in f.loops:
                loop[col_layer] = rgba


# ---------------------------------------------------------------------------
# 1. PARISIAN BOUQUINISTES BOOKSTALLS (`props_bouquinistes_01`)
# ---------------------------------------------------------------------------

def _add_bouquiniste_stall(
    bm: bmesh.types.BMesh,
    col_layer,
    origin: tuple[float, float, float],
    yaw: float,
    is_open: bool,
    seed: int,
) -> None:
    """Build one museum-grade Parisian Bouquiniste wooden box (~2.0m x 0.80m x 0.66m) mounted on quay parapet.

    Material slots:
      0 = Bouquiniste_Green_Wood (Morris-green painted timber planks)
      1 = Bouquiniste_Forged_Iron (hinges, clamps, corner brackets, hasps, brass-tinted padlocks, stay rods)
      2 = Bouquiniste_Vintage_Books (vertex-colored vintage hardcovers & sepia Parisian lithograph prints)
    """
    rng = random.Random(seed * 97 + 13)
    w = 2.00
    hw = w * 0.5  # 1.00m
    d = 0.80
    hd = d * 0.5  # 0.40m (z = -0.40 river back, z = +0.40 promenade front)
    h_back = 0.66
    h_front = 0.50
    wall_t = 0.042

    wood_main = (1.0, 1.0, 1.0)
    wood_trim = (0.90, 0.93, 0.90)
    wood_inner = (0.78, 0.82, 0.78)
    iron_dark = (0.85, 0.87, 0.90)
    brass_lock = (1.0, 0.86, 0.50)

    # 1. Forged-iron parapet mounting saddle clamps clasping the stone quay coping underneath (y = -0.14..+0.02)
    for cx in (-0.72, 0.0, 0.72):
        # Bottom flange resting atop coping
        _add_local_box(bm, cx - 0.045, cx + 0.045, -0.015, 0.022, -0.33, 0.33, origin, yaw, mat_idx=1, color=iron_dark, col_layer=col_layer)
        # Front & back vertical clamp jaws gripping the 0.58m stone coping sides
        for cz in (-0.315, 0.315):
            _add_local_box(bm, cx - 0.040, cx + 0.040, -0.145, 0.015, cz - 0.014, cz + 0.014, origin, yaw, mat_idx=1, color=iron_dark, col_layer=col_layer)

    # 2. Timber Base Deck & Plinth Trim (y = 0.00..0.065)
    _add_local_box(bm, -hw, hw, 0.00, 0.065, -hd, hd, origin, yaw, mat_idx=0, color=wood_trim, col_layer=col_layer, bevel=0.010)

    # 3. Sloped Wooden Carcass (individual horizontal plank tiers for subtle plank grooves!)
    # Back wall (river side, z = -hd .. -hd+wall_t, height 0.66m, 4 horizontal planks)
    n_planks_back = 4
    ph_b = (h_back - 0.065) / n_planks_back
    for i in range(n_planks_back):
        y0 = 0.065 + i * ph_b + 0.003
        y1 = 0.065 + (i + 1) * ph_b - 0.003
        _add_local_box(bm, -hw, hw, y0, y1, -hd, -hd + wall_t, origin, yaw, mat_idx=0, color=wood_main, col_layer=col_layer)

    # Front wall (promenade side, z = hd-wall_t .. hd, height 0.50m, 3 horizontal planks)
    n_planks_front = 3
    ph_f = (h_front - 0.065) / n_planks_front
    for i in range(n_planks_front):
        y0 = 0.065 + i * ph_f + 0.003
        y1 = 0.065 + (i + 1) * ph_f - 0.003
        _add_local_box(bm, -hw, hw, y0, y1, hd - wall_t, hd, origin, yaw, mat_idx=0, color=wood_main, col_layer=col_layer)

    # Left & Right sloped timber end walls (stepped trapezoidal profile matching front 0.50m -> back 0.66m)
    for sx in (-1.0, 1.0):
        x0 = sx * (hw - wall_t) if sx > 0 else -hw
        x1 = hw if sx > 0 else sx * (hw - wall_t)
        # Main lower rectangle
        _add_local_box(bm, x0, x1, 0.065, h_front, -hd + wall_t, hd - wall_t, origin, yaw, mat_idx=0, color=wood_main, col_layer=col_layer)
        # Upper sloped cheek wedge built cleanly with 4 stepped-trapezoid prism vertices
        v_s = [
            bm.verts.new(_local_to_blender(x0, h_front, -hd, origin, yaw)),
            bm.verts.new(_local_to_blender(x1, h_front, -hd, origin, yaw)),
            bm.verts.new(_local_to_blender(x1, h_front, hd, origin, yaw)),
            bm.verts.new(_local_to_blender(x0, h_front, hd, origin, yaw)),
            bm.verts.new(_local_to_blender(x0, h_back, -hd, origin, yaw)),
            bm.verts.new(_local_to_blender(x1, h_back, -hd, origin, yaw)),
        ]
        for q in (
            (v_s[0], v_s[3], v_s[4]),
            (v_s[1], v_s[5], v_s[2]),
            (v_s[4], v_s[5], v_s[2], v_s[3]),
            (v_s[0], v_s[4], v_s[5], v_s[1]),
        ):
            f = bm.faces.new(q)
            f.material_index = 0
            f.smooth = False
            for loop in f.loops:
                loop[col_layer] = (*wood_main, 1.0)

        # Vertical timber corner framing stiles + forged iron corner L-brackets
        for sz in (-hd + 0.032, hd - 0.032):
            ch = h_back if sz < 0 else h_front
            bx0 = sx * (hw - 0.055) if sx > 0 else -hw - 0.008
            bx1 = hw + 0.008 if sx > 0 else sx * (hw - 0.055)
            _add_local_box(bm, bx0, bx1, 0.06, ch, sz - 0.036, sz + 0.036, origin, yaw, mat_idx=0, color=wood_trim, col_layer=col_layer)
            # Forged-iron reinforcing corner brackets (top & bottom)
            for by in (0.08, ch - 0.09):
                _add_local_box(bm, bx0 - 0.004, bx1 + 0.004, by, by + 0.055, sz - 0.042, sz + 0.042, origin, yaw, mat_idx=1, color=iron_dark, col_layer=col_layer)

    # Interior wooden tray floor (elevated display bed at y = 0.28m) & 2 compartment dividers
    _add_local_box(bm, -hw + wall_t, hw - wall_t, 0.24, 0.28, -hd + wall_t, hd - wall_t, origin, yaw, mat_idx=0, color=wood_inner, col_layer=col_layer)
    for div_x in (-0.33, 0.33):
        _add_local_box(bm, div_x - 0.015, div_x + 0.015, 0.28, 0.48, -hd + wall_t, hd - wall_t, origin, yaw, mat_idx=0, color=wood_inner, col_layer=col_layer)

    # 4. HINGED LID + FORGED-IRON STRAP HINGES + PADLOCKS OR OPEN BOOK DISPLAY!
    # Closed lid natural pitch angle from back (y=0.66, z=-0.40) to front (y=0.50, z=+0.40):
    slope_ang = math.atan2(h_back - h_front, d)  # +0.197 rad (tilted down toward +Z)
    lid_len = math.hypot(d + 0.06, h_back - h_front) + 0.02  # ~0.89m
    hinge_y = h_back + 0.012
    hinge_z = -hd + 0.015

    # 3 Heavy Forged-Iron Strap Hinges along the back top ridge (knuckle barrel + back-wall strap + rivets)
    for hx in (-0.72, 0.0, 0.72):
        # Back-wall fixed iron strap leaf
        _add_local_box(bm, hx - 0.024, hx + 0.024, h_back - 0.24, h_back + 0.01, -hd - 0.014, -hd + 0.002, origin, yaw, mat_idx=1, color=iron_dark, col_layer=col_layer)
        # Cylindrical hinge knuckle barrel
        _add_local_cyl(bm, (hx - 0.036, hinge_y, hinge_z - 0.022), (hx + 0.036, hinge_y, hinge_z - 0.022), 0.015, 0.015, origin, yaw, segments=8, mat_idx=1, color=iron_dark, col_layer=col_layer)

    if not is_open:
        # ---- CLOSED & PADLOCKED BOUQUINISTE BOX ----
        # In _xform: y' = py + dy*cos(t) - dz*sin(t), so positive +slope_ang tilts +Z DOWNWARD from h_back to h_front!
        closed_pitch = slope_ang
        _add_local_box(
            bm,
            -hw - 0.025,
            hw + 0.025,
            hinge_y - 0.010,
            hinge_y + 0.036,
            hinge_z - 0.02,
            hinge_z + lid_len,
            origin,
            yaw,
            mat_idx=0,
            color=wood_main,
            col_layer=col_layer,
            tilt_x_rad=closed_pitch,
            pivot_yz=(hinge_y, hinge_z),
            bevel=0.010,
        )
        # Top lid iron hinge straps extending forward onto closed lid
        for hx in (-0.72, 0.0, 0.72):
            _add_local_box(
                bm,
                hx - 0.022,
                hx + 0.022,
                hinge_y + 0.032,
                hinge_y + 0.046,
                hinge_z - 0.01,
                hinge_z + 0.34,
                origin,
                yaw,
                mat_idx=1,
                color=iron_dark,
                col_layer=col_layer,
                tilt_x_rad=closed_pitch,
                pivot_yz=(hinge_y, hinge_z),
            )

        # 2 Forged-Iron Locking Hasps + Staples + Detailed Brass/Iron Padlocks on front rim!
        for lx in (-0.58, 0.58):
            # Hasp strap folding down from front lid lip over front wall
            _add_local_box(bm, lx - 0.022, lx + 0.022, h_front - 0.13, h_front + 0.032, hd, hd + 0.018, origin, yaw, mat_idx=1, color=iron_dark, col_layer=col_layer)
            # Staple eye protruding from front wall
            _add_local_box(bm, lx - 0.012, lx + 0.012, h_front - 0.115, h_front - 0.088, hd, hd + 0.038, origin, yaw, mat_idx=1, color=iron_dark, col_layer=col_layer)
            # Padlock body (distinct warm antique-brass tint via COLOR_0!)
            _add_local_box(bm, lx - 0.030, lx + 0.030, h_front - 0.188, h_front - 0.118, hd + 0.014, hd + 0.046, origin, yaw, mat_idx=1, color=brass_lock, col_layer=col_layer, bevel=0.006)
            # Padlock U-shackle arch (left leg, right leg, top bar)
            _add_local_cyl(bm, (lx - 0.017, h_front - 0.120, hd + 0.030), (lx - 0.017, h_front - 0.084, hd + 0.030), 0.006, 0.006, origin, yaw, segments=6, mat_idx=1, color=iron_dark, col_layer=col_layer)
            _add_local_cyl(bm, (lx + 0.017, h_front - 0.120, hd + 0.030), (lx + 0.017, h_front - 0.084, hd + 0.030), 0.006, 0.006, origin, yaw, segments=6, mat_idx=1, color=iron_dark, col_layer=col_layer)
            _add_local_cyl(bm, (lx - 0.019, h_front - 0.084, hd + 0.030), (lx + 0.019, h_front - 0.084, hd + 0.030), 0.006, 0.006, origin, yaw, segments=6, mat_idx=1, color=iron_dark, col_layer=col_layer)

    else:
        # ---- PROPPED-OPEN DISPLAY BOUQUINISTE BOX ----
        # Negative -86 deg swings +Z UPWARD above back ridge so underside (prints) faces +Z promenade!
        open_pitch = -math.radians(86.0)
        _add_local_box(
            bm,
            -hw - 0.025,
            hw + 0.025,
            hinge_y - 0.010,
            hinge_y + 0.034,
            hinge_z - 0.02,
            hinge_z + lid_len,
            origin,
            yaw,
            mat_idx=0,
            color=wood_main,
            col_layer=col_layer,
            tilt_x_rad=open_pitch,
            pivot_yz=(hinge_y, hinge_z),
            bevel=0.009,
        )
        # Decorative inner perimeter framing battens on propped-open lid
        for bx0, bx1 in ((-hw - 0.01, -hw + 0.05), (hw - 0.05, hw + 0.01)):
            _add_local_box(
                bm,
                bx0,
                bx1,
                hinge_y - 0.026,
                hinge_y - 0.008,
                hinge_z + 0.02,
                hinge_z + lid_len - 0.02,
                origin,
                yaw,
                mat_idx=0,
                color=wood_trim,
                col_layer=col_layer,
                tilt_x_rad=open_pitch,
                pivot_yz=(hinge_y, hinge_z),
            )
        # Iron hinge straps visible on the back exterior of the propped-open lid
        for hx in (-0.72, 0.0, 0.72):
            _add_local_box(
                bm,
                hx - 0.022,
                hx + 0.022,
                hinge_y + 0.030,
                hinge_y + 0.044,
                hinge_z - 0.01,
                hinge_z + 0.32,
                origin,
                yaw,
                mat_idx=1,
                color=iron_dark,
                col_layer=col_layer,
                tilt_x_rad=open_pitch,
                pivot_yz=(hinge_y, hinge_z),
            )

        # 2 Diagonal Wrought-Iron Lid Stay Rods cleanly bracing the upright open lid!
        for sx in (-hw + 0.045, hw - 0.045):
            _add_local_cyl(
                bm,
                (sx, h_front + 0.04, 0.16),
                (sx, hinge_y + 0.56, hinge_z + 0.04),
                0.009,
                0.009,
                origin,
                yaw,
                segments=6,
                mat_idx=1,
                color=iron_dark,
                col_layer=col_layer,
            )

        # 3 Vintage Framed Parisian Lithograph Prints clipped to the promenade-facing inner face of open lid!
        print_palettes = [
            ((0.92, 0.87, 0.76), (0.34, 0.28, 0.22)),  # antique Notre-Dame sepia etching
            ((0.90, 0.86, 0.77), (0.26, 0.35, 0.42)),  # vintage blue-slate Paris river map
            ((0.93, 0.88, 0.78), (0.50, 0.26, 0.20)),  # Belle Époque red-ochre poster print
        ]
        for pi, px in enumerate((-0.62, 0.0, 0.62)):
            mat_col, ink_col = print_palettes[(pi + seed) % len(print_palettes)]
            # Cream mat board card mounted on lid interior (dy < 0 -> faces +Z promenade when open!)
            _add_local_box(
                bm,
                px - 0.22,
                px + 0.22,
                hinge_y - 0.028,
                hinge_y - 0.010,
                hinge_z + 0.16,
                hinge_z + 0.74,
                origin,
                yaw,
                mat_idx=2,
                color=mat_col,
                col_layer=col_layer,
                tilt_x_rad=open_pitch,
                pivot_yz=(hinge_y, hinge_z),
            )
            # Inner etched print artwork rectangle
            _add_local_box(
                bm,
                px - 0.16,
                px + 0.16,
                hinge_y - 0.036,
                hinge_y - 0.026,
                hinge_z + 0.24,
                hinge_z + 0.66,
                origin,
                yaw,
                mat_idx=2,
                color=ink_col,
                col_layer=col_layer,
                tilt_x_rad=open_pitch,
                pivot_yz=(hinge_y, hinge_z),
            )

        # Rows of Vintage Parisian Hardcover Books inside the 3 wooden compartments (stepped higher at rear!)
        book_palette = [
            (0.50, 0.14, 0.16),  # burgundy morocco leather
            (0.14, 0.24, 0.38),  # Parisian midnight navy
            (0.16, 0.34, 0.24),  # antique bottle green
            (0.74, 0.52, 0.22),  # warm gilded ochre
            (0.88, 0.82, 0.70),  # cream French paperback (Gallimard!)
            (0.40, 0.20, 0.32),  # faded plum cloth
            (0.58, 0.34, 0.20),  # aged calfskin sienna
            (0.24, 0.36, 0.44),  # slate teal linen
        ]
        compartments = [(-0.94, -0.36), (-0.30, 0.30), (0.36, 0.94)]
        # Rear stepped display row sits slightly higher than front row for eye-level readability!
        for row_z, row_base_y, row_depth in ((-0.17, 0.34, 0.24), (0.16, 0.29, 0.24)):
            for cx0, cx1 in compartments:
                cur_x = cx0 + 0.015
                while cur_x < cx1 - 0.045:
                    bw = rng.uniform(0.026, 0.046)
                    if cur_x + bw > cx1 - 0.01:
                        break
                    bh = rng.uniform(0.20, 0.275)
                    bd = rng.uniform(row_depth * 0.78, row_depth * 0.96)
                    col = book_palette[rng.randrange(len(book_palette))]
                    lean = rng.uniform(-0.10, 0.10) if cur_x > cx1 - 0.12 else rng.uniform(-0.02, 0.02)
                    _add_local_box(
                        bm,
                        cur_x,
                        cur_x + bw - 0.002,
                        row_base_y,
                        row_base_y + bh,
                        row_z - bd * 0.5,
                        row_z + bd * 0.5,
                        origin,
                        yaw,
                        mat_idx=2,
                        color=col,
                        col_layer=col_layer,
                        tilt_z_rad=lean,
                        pivot_xy=(cur_x + bw * 0.5, row_base_y),
                    )
                    cur_x += bw + rng.uniform(0.002, 0.006)


def _build_bouquinistes_mesh(name: str, layout: dict) -> tuple[bpy.types.Mesh, list[dict]]:
    bm = bmesh.new()
    col_layer = bm.loops.layers.color.new("Col")

    parapet_top_y = layout["parapetTopY"]  # 0.925
    north_z = 0.5 * (layout["north"]["parapetZ0"] + layout["north"]["parapetZ1"])  # 45.57
    south_z = 0.5 * (layout["south"]["parapetZ0"] + layout["south"]["parapetZ1"])  # 73.43

    # 4 Authentic Parisian Bouquiniste groups mounted atop upper quay stone parapets
    # North stalls face -Z (yaw = pi) toward the North pedestrian promenade
    # South stalls face +Z (yaw = 0) toward the South Left Bank promenade
    stalls = [
        # Group 1: North-West (right beside NW descent stairs, x = -24.1 .. -17.7)
        {"x": -23.1, "z": north_z, "yaw": math.pi, "open": True, "seed": 1},
        {"x": -20.9, "z": north_z, "yaw": math.pi, "open": True, "seed": 2},
        {"x": -18.7, "z": north_z, "yaw": math.pi, "open": False, "seed": 3},
        # Group 2: North-East (right beside NE descent stairs, x = +17.7 .. +24.1)
        {"x": 18.7, "z": north_z, "yaw": math.pi, "open": False, "seed": 4},
        {"x": 20.9, "z": north_z, "yaw": math.pi, "open": True, "seed": 5},
        {"x": 23.1, "z": north_z, "yaw": math.pi, "open": True, "seed": 6},
        # Group 3: North-Far-East (x = +27.8 .. +32.0)
        {"x": 28.8, "z": north_z, "yaw": math.pi, "open": True, "seed": 7},
        {"x": 31.0, "z": north_z, "yaw": math.pi, "open": False, "seed": 8},
        # Group 4: South-West Left Bank (clear of SW stairs -16..-12 and chest at -24, 76)
        {"x": -21.6, "z": south_z, "yaw": 0.0, "open": True, "seed": 9},
        {"x": -19.4, "z": south_z, "yaw": 0.0, "open": False, "seed": 10},
    ]

    for st in stalls:
        _add_bouquiniste_stall(
            bm,
            col_layer=col_layer,
            origin=(st["x"], parapet_top_y, st["z"]),
            yaw=st["yaw"],
            is_open=st["open"],
            seed=st["seed"],
        )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.validate(clean_customdata=False)
    mesh.update()
    return mesh, stalls


# ---------------------------------------------------------------------------
# 2. PARISIAN CAST-IRON & WOOD PARK BENCHES (`props_benches_01`)
# ---------------------------------------------------------------------------

def _add_parisian_bench(
    bm: bmesh.types.BMesh,
    col_layer,
    origin: tuple[float, float, float],
    yaw: float,
) -> None:
    """Build one authentic Parisian Davioud-style cast-iron & curved wood slat bench (1.86m x 0.66m x 0.86m).

    Material slots:
      0 = Bench_CastIron_MorrisGreen (scrolled leg frames, armrests, under-seat volutes, carriage bolts)
      1 = Bench_Timber_Slats (contoured warm satin oak seat & backrest slats)
    """
    bench_w = 1.86
    hw = bench_w * 0.5  # 0.93m
    iron_col = (1.0, 1.0, 1.0)
    wood_col = (1.0, 1.0, 1.0)

    # 3 Sculpted Cast-Iron Leg Frames (Left -0.76, Center 0.0, Right +0.76)
    for fi, fx in enumerate((-0.76, 0.0, 0.76)):
        is_end = fi != 1

        # Flared front & rear cast-iron anchor feet resting on promenade
        _add_local_box(bm, fx - 0.042, fx + 0.042, 0.0, 0.035, 0.19, 0.30, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer, bevel=0.006)
        _add_local_box(bm, fx - 0.042, fx + 0.042, 0.0, 0.035, -0.30, -0.19, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer, bevel=0.006)

        # S-Curved Front Leg sweeping up into seat front edge
        front_leg = [
            (0.02, 0.25),
            (0.14, 0.21),
            (0.28, 0.20),
            (0.41, 0.23),
            (0.44, 0.25),
        ]
        _add_local_swept_ribbon(bm, front_leg, fx, 0.020, 0.024, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer)

        # S-Curved Rear Leg sweeping seamlessly up into ergonomic reclined backrest spine!
        rear_spine = [
            (0.02, -0.25),
            (0.15, -0.21),
            (0.30, -0.17),
            (0.43, -0.18),
            (0.56, -0.23),
            (0.70, -0.27),
            (0.84, -0.31),
        ]
        _add_local_swept_ribbon(bm, rear_spine, fx, 0.020, 0.024, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer)

        # Curved seat-cradle rib connecting front & rear legs
        seat_rib = [
            (0.44, 0.25),
            (0.435, 0.12),
            (0.420, -0.02),
            (0.415, -0.14),
            (0.435, -0.18),
        ]
        _add_local_swept_ribbon(bm, seat_rib, fx, 0.018, 0.020, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer)

        # Decorative lower cast-iron scroll stretcher arch between front & rear legs
        scroll_brace = [
            (0.24, 0.20),
            (0.29, 0.11),
            (0.31, 0.00),
            (0.29, -0.11),
            (0.24, -0.19),
        ]
        _add_local_swept_ribbon(bm, scroll_brace, fx, 0.014, 0.016, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer)

        # Graceful looped cast-iron armrests on left & right end frames!
        if is_end:
            arm_loop = [
                (0.44, 0.23),
                (0.51, 0.235),
                (0.57, 0.215),
                (0.615, 0.17),
                (0.625, 0.04),
                (0.620, -0.10),
                (0.605, -0.22),
            ]
            _add_local_swept_ribbon(bm, arm_loop, fx, 0.022, 0.018, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer)

    # Longitudinal cast-iron under-seat tie rod connecting all 3 frames
    _add_local_cyl(bm, (-0.76, 0.29, 0.0), (0.76, 0.29, 0.0), 0.014, 0.014, origin, yaw, segments=8, mat_idx=0, color=iron_col, col_layer=col_layer)

    # 4 Contoured Warm Timber Seat Slats (front-to-back ergonomic scoop)
    seat_slats = [
        # (y_center, z_center, pitch_rad)
        (0.456, 0.225, math.radians(-14.0)),
        (0.452, 0.115, math.radians(-4.0)),
        (0.440, 0.002, math.radians(4.0)),
        (0.436, -0.110, math.radians(8.0)),
    ]
    for sy, sz, spitch in seat_slats:
        _add_local_box(
            bm,
            -hw,
            hw,
            sy - 0.015,
            sy + 0.015,
            sz - 0.044,
            sz + 0.044,
            origin,
            yaw,
            mat_idx=1,
            color=wood_col,
            col_layer=col_layer,
            tilt_x_rad=spitch,
            pivot_yz=(sy, sz),
            bevel=0.006,
        )
        # Sleek iron carriage bolt heads along the 3 frame ribs
        for fx in (-0.76, 0.0, 0.76):
            _add_local_box(bm, fx - 0.008, fx + 0.008, sy + 0.013, sy + 0.017, sz - 0.008, sz + 0.008, origin, yaw, mat_idx=0, color=iron_col, col_layer=col_layer)

    # 4 Ergonomic Reclined Backrest Timber Slats
    back_slats = [
        (0.555, -0.210, math.radians(-74.0)),
        (0.655, -0.242, math.radians(-74.0)),
        (0.755, -0.272, math.radians(-74.0)),
        (0.848, -0.300, math.radians(-72.0)),
    ]
    for by, bz, bpitch in back_slats:
        _add_local_box(
            bm,
            -hw,
            hw,
            by - 0.014,
            by + 0.014,
            bz - 0.040,
            bz + 0.040,
            origin,
            yaw,
            mat_idx=1,
            color=wood_col,
            col_layer=col_layer,
            tilt_x_rad=bpitch,
            pivot_yz=(by, bz),
            bevel=0.006,
        )


def _build_benches_mesh(name: str, layout: dict) -> tuple[bpy.types.Mesh, list[dict]]:
    bm = bmesh.new()
    col_layer = bm.loops.layers.color.new("Col")

    upper_y = layout["upperY"]  # +0.025 on promenades

    # 10 tastefully placed Parisian benches clearing Point Zero (0,24 r=3.4), spawn (0,34),
    # all 10 lamps, trees, chests, waypoints, and all 4 staircases!
    bench_specs = [
        # North Upper Quay Promenade (facing South +Z toward Seine & Bridge!)
        {"id": "bench_00", "pos": (-9.0, upper_y, 43.35), "yaw": 0.0},
        {"id": "bench_01", "pos": (9.0, upper_y, 43.35), "yaw": 0.0},
        {"id": "bench_02", "pos": (-28.0, upper_y, 43.35), "yaw": 0.0},
        {"id": "bench_03", "pos": (27.0, upper_y, 43.35), "yaw": 0.0},
        # South Upper Quay Promenade (facing North -Z toward Notre-Dame & Seine!)
        {"id": "bench_04", "pos": (-9.0, upper_y, 75.55), "yaw": math.pi},
        {"id": "bench_05", "pos": (9.0, upper_y, 75.55), "yaw": math.pi},
        # Parvis Notre-Dame Perimeter (framing the square facing inward toward Point Zero!)
        {"id": "bench_06", "pos": (-18.8, 0.0, 29.0), "yaw": math.pi * 0.5},
        {"id": "bench_07", "pos": (18.8, 0.0, 29.0), "yaw": -math.pi * 0.5},
        {"id": "bench_08", "pos": (-18.8, 0.0, 14.5), "yaw": math.pi * 0.5},
        {"id": "bench_09", "pos": (18.8, 0.0, 14.5), "yaw": -math.pi * 0.5},
    ]

    colliders: list[dict] = []
    for sp in bench_specs:
        _add_parisian_bench(bm, col_layer=col_layer, origin=sp["pos"], yaw=sp["yaw"])
        px, py, pz = sp["pos"]
        # Oriented AABB half-extents for COL_ box
        if abs(math.sin(sp["yaw"])) > 0.7:
            hx, hz = 0.36, 0.96
        else:
            hx, hz = 0.96, 0.36
        colliders.append(
            {
                "name": f"COL_{sp['id']}",
                "x0": px - hx,
                "x1": px + hx,
                "y0": py,
                "y1": py + 0.90,
                "z0": pz - hz,
                "z1": pz + hz,
            }
        )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.validate(clean_customdata=False)
    mesh.update()
    return mesh, colliders


# ---------------------------------------------------------------------------
# Material, Collider & Preview Helpers
# ---------------------------------------------------------------------------

def _downscale_material_images(mat: bpy.types.Material, rough_size: int = 512, normal_size: int | None = None, diffuse_size: int | None = None) -> None:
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


def _create_books_material(wood_nor_path: Path | None) -> bpy.types.Material:
    """Create lightweight vertex-colored vintage book & antique print material (zero extra textures!)."""
    mat = bpy.data.materials.new("Bouquiniste_Vintage_Books")
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    out_n.location = (520, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (200, 0)
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 0.78

    vcol = nt.nodes.new("ShaderNodeVertexColor")
    vcol.layer_name = "Col"
    vcol.location = (-120, 140)
    nt.links.new(vcol.outputs["Color"], bsdf.inputs["Base Color"])

    if wood_nor_path is not None and wood_nor_path.exists():
        uv_n = nt.nodes.new("ShaderNodeUVMap")
        uv_n.uv_map = "UVMap"
        uv_n.location = (-600, -180)
        tex_n = nt.nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(str(wood_nor_path), check_existing=True)
        img.colorspace_settings.name = "Non-Color"
        try:
            img.pack()
        except Exception:
            pass
        tex_n.image = img
        tex_n.location = (-360, -180)
        norm_n = nt.nodes.new("ShaderNodeNormalMap")
        norm_n.location = (-60, -180)
        norm_n.uv_map = "UVMap"
        norm_n.inputs["Strength"].default_value = 0.16
        nt.links.new(uv_n.outputs["UV"], tex_n.inputs["Vector"])
        nt.links.new(tex_n.outputs["Color"], norm_n.inputs["Color"])
        nt.links.new(norm_n.outputs["Normal"], bsdf.inputs["Normal"])

    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
    return mat


def _create_collider_object(spec: dict) -> bpy.types.Object:
    bm = bmesh.new()
    v = [
        bm.verts.new(Vector(three_to_blender(spec["x0"], spec["y0"], spec["z0"]))),
        bm.verts.new(Vector(three_to_blender(spec["x1"], spec["y0"], spec["z0"]))),
        bm.verts.new(Vector(three_to_blender(spec["x1"], spec["y0"], spec["z1"]))),
        bm.verts.new(Vector(three_to_blender(spec["x0"], spec["y0"], spec["z1"]))),
        bm.verts.new(Vector(three_to_blender(spec["x0"], spec["y1"], spec["z0"]))),
        bm.verts.new(Vector(three_to_blender(spec["x1"], spec["y1"], spec["z0"]))),
        bm.verts.new(Vector(three_to_blender(spec["x1"], spec["y1"], spec["z1"]))),
        bm.verts.new(Vector(three_to_blender(spec["x0"], spec["y1"], spec["z1"]))),
    ]
    for q in (
        (v[0], v[3], v[2], v[1]),
        (v[4], v[5], v[6], v[7]),
        (v[0], v[1], v[5], v[4]),
        (v[2], v[3], v[7], v[6]),
        (v[0], v[4], v[7], v[3]),
        (v[1], v[2], v[6], v[5]),
    ):
        bm.faces.new(q)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(f"{spec['name']}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(spec["name"], mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.hide_render = True
    return obj


def _look_at_rotation(cam_pos: Vector, target: Vector):
    return (target - cam_pos).to_track_quat("-Z", "Y").to_euler()


def _render_street_props_preview(
    bouq_obj: bpy.types.Object,
    bench_obj: bpy.types.Object,
    layout: dict,
    out_png: Path,
    samples: int = 44,
) -> Path:
    """Render a 1280x720 dual-panel Golden Hour Cycles preview: Left = Open+Locked Bouquinistes, Right = Parisian Bench."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene

    prev_cam = scene.camera
    prev_world = scene.world
    prev_hide = {o: o.hide_render for o in bpy.data.objects}

    for o in bpy.data.objects:
        o.hide_render = o not in (bouq_obj, bench_obj)

    created_objs: list[bpy.types.Object] = []
    created_mats: list[bpy.types.Material] = []

    # Temporary studio limestone quay plinth + cobblestone floor so props have grounded Parisian context!
    bm_ctx = bmesh.new()
    # Ground plane around North-West promenade & benches
    def _box(x0, x1, y0, y1, z0, z1):
        pts = [
            bm_ctx.verts.new(Vector(three_to_blender(x0, y0, z0))),
            bm_ctx.verts.new(Vector(three_to_blender(x1, y0, z0))),
            bm_ctx.verts.new(Vector(three_to_blender(x1, y0, z1))),
            bm_ctx.verts.new(Vector(three_to_blender(x0, y0, z1))),
            bm_ctx.verts.new(Vector(three_to_blender(x0, y1, z0))),
            bm_ctx.verts.new(Vector(three_to_blender(x1, y1, z0))),
            bm_ctx.verts.new(Vector(three_to_blender(x1, y1, z1))),
            bm_ctx.verts.new(Vector(three_to_blender(x0, y1, z1))),
        ]
        for q in ((pts[0], pts[3], pts[2], pts[1]), (pts[4], pts[5], pts[6], pts[7]), (pts[0], pts[1], pts[5], pts[4]), (pts[2], pts[3], pts[7], pts[6]), (pts[0], pts[4], pts[7], pts[3]), (pts[1], pts[2], pts[6], pts[5])):
            bm_ctx.faces.new(q)

    # Promenade slab & stone parapet under NW Bouquiniste group
    _box(-35.0, 5.0, -0.20, 0.025, 38.0, 46.2)
    _box(-26.0, -16.5, 0.025, layout["parapetTopY"], 45.28, 45.86)
    bmesh.ops.recalc_face_normals(bm_ctx, faces=bm_ctx.faces)
    ctx_mesh = bpy.data.meshes.new("_PrevPropsCtxMesh")
    bm_ctx.to_mesh(ctx_mesh)
    bm_ctx.free()
    ctx_mat = bpy.data.materials.new("_PrevPropsCtxMat")
    nt_c = ctx_mat.node_tree
    nt_c.nodes.clear()
    out_c = nt_c.nodes.new("ShaderNodeOutputMaterial")
    bsdf_c = nt_c.nodes.new("ShaderNodeBsdfPrincipled")
    nt_c.links.new(bsdf_c.outputs["BSDF"], out_c.inputs["Surface"])
    bsdf_c.inputs["Base Color"].default_value = (0.48, 0.44, 0.37, 1.0)
    bsdf_c.inputs["Roughness"].default_value = 0.78
    ctx_mesh.materials.append(ctx_mat)
    ctx_obj = bpy.data.objects.new("_PrevPropsCtx", ctx_mesh)
    scene.collection.objects.link(ctx_obj)
    created_objs.append(ctx_obj)
    created_mats.append(ctx_mat)

    prev_world_new = bpy.data.worlds.new("_PropsPreviewWorld")
    nt_pw = prev_world_new.node_tree
    nt_pw.nodes.clear()
    out_w = nt_pw.nodes.new("ShaderNodeOutputWorld")
    bg_w = nt_pw.nodes.new("ShaderNodeBackground")
    tc = nt_pw.nodes.new("ShaderNodeTexCoord")
    sz = nt_pw.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt_pw.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.50, 0.34, 0.22, 1.0)
    ramp.color_ramp.elements[1].position = 0.45
    ramp.color_ramp.elements[1].color = (0.16, 0.27, 0.44, 1.0)
    nt_pw.links.new(tc.outputs["Generated"], sz.inputs["Vector"])
    nt_pw.links.new(sz.outputs["Z"], ramp.inputs["Fac"])
    nt_pw.links.new(ramp.outputs["Color"], bg_w.inputs["Color"])
    bg_w.inputs["Strength"].default_value = 1.2
    nt_pw.links.new(bg_w.outputs["Background"], out_w.inputs["Surface"])
    scene.world = prev_world_new

    sun_d = bpy.data.lights.new("_PrevPropsSun", type="SUN")
    sun_d.energy = 4.6
    sun_d.color = (1.0, 0.80, 0.56)
    sun_d.angle = math.radians(2.2)
    sun_o = bpy.data.objects.new("_PrevPropsSun", sun_d)
    scene.collection.objects.link(sun_o)
    sun_o.rotation_euler = (math.radians(62.0), math.radians(10.0), math.radians(38.0))
    created_objs.append(sun_o)

    # Soft cool fill light so dark Morris-green wood planks, hinges & padlocks read crisply
    fill_d = bpy.data.lights.new("_PrevPropsFill", type="AREA")
    fill_d.energy = 280.0
    fill_d.color = (0.76, 0.86, 1.0)
    fill_d.size = 4.0
    fill_o = bpy.data.objects.new("_PrevPropsFill", fill_d)
    scene.collection.objects.link(fill_o)
    fill_o.location = Vector(three_to_blender(-18.0, 3.8, 41.0))
    fill_o.rotation_euler = _look_at_rotation(fill_o.location, Vector(three_to_blender(-20.0, 1.2, 45.5)))
    created_objs.append(fill_o)

    cam_d = bpy.data.cameras.new("_PropsPrevCam")
    cam_o = bpy.data.objects.new("_PropsPrevCam", cam_d)
    scene.collection.objects.link(cam_o)
    created_objs.append(cam_o)
    scene.camera = cam_o

    configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100

    tmp_left = out_png.parent / "_tmp_bouq.png"
    tmp_right = out_png.parent / "_tmp_bench.png"

    # Left (768x720): Close-up on NW Bouquiniste stalls (upright open book+print display + flush padlocked box!)
    # Right (512x720): 3/4 hero close-up on Parisian cast-iron & wood Davioud bench at (-9.0, 0.025, 43.35)
    shots = [
        (tmp_left, 768, 720, 35.0, Vector(three_to_blender(-17.3, 1.92, 41.8)), Vector(three_to_blender(-20.4, 1.62, 45.55))),
        (tmp_right, 512, 720, 44.0, Vector(three_to_blender(-7.15, 1.15, 45.15)), Vector(three_to_blender(-9.0, 0.44, 43.35))),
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

        comp = bpy.data.images.new("_PropsPrevComp", width=1280, height=720, alpha=False, float_buffer=False)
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

def build_street_props(
    bake_resolution: int | None = None,
    render_preview: bool = True,
    save_blend: bool = True,
    layout_path: Path = WORLD_LAYOUT_PATH,
) -> list[dict]:
    """Build Parisian Bouquinistes (`props_bouquinistes_01`) and cast-iron benches (`props_benches_01`)."""
    layout = load_seine_layout(layout_path)
    bake_res = int(bake_resolution) if bake_resolution is not None else 1024
    BAKE_DIR.mkdir(parents=True, exist_ok=True)

    # ------------------------------------------------------------------
    # ASSET A: Parisian Bouquinistes Bookstalls (`props_bouquinistes_01`)
    # ------------------------------------------------------------------
    bouq_id = "props_bouquinistes_01"
    bouq_mesh, stall_specs = _build_bouquinistes_mesh(f"{bouq_id}_LOD0", layout)
    bouq_obj = bpy.data.objects.new(f"{bouq_id}_LOD0", bouq_mesh)
    bpy.context.scene.collection.objects.link(bouq_obj)

    bouq_uv = ensure_dual_uvs(
        bouq_obj,
        real_world_tile_m=1.15,
        ao_angle_limit_deg=66.0,
        ao_island_margin=0.015,
    )

    bouq_wood_mat, ph_wood = build_polyhaven_material(
        asset_id="wood_planks",
        material_name="Bouquiniste_Green_Wood",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.2, 1.2),
        tint_hex="#1f4632",
        highlight_hex="#3a684f",
        tint_tag="bouquiniste_green",
        metallic=0.0,
        roughness_range=(0.38, 0.64),
        normal_strength=0.72,
        coat_weight=0.14,
        coat_roughness=0.36,
        update_credits=True,
    )
    bouq_iron_mat, ph_iron = build_polyhaven_material(
        asset_id="metal_plate_02",
        material_name="Bouquiniste_Forged_Iron",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(2.4, 2.4),
        tint_hex="#34393c",
        highlight_hex="#687075",
        tint_tag="bouq_hardware",
        metallic=0.84,
        roughness_range=(0.30, 0.54),
        normal_strength=0.68,
        update_credits=True,
    )
    bouq_books_mat = _create_books_material(ph_wood["maps"].get("nor_gl"))

    _downscale_material_images(bouq_wood_mat, rough_size=512)
    _downscale_material_images(bouq_iron_mat, rough_size=512, normal_size=512, diffuse_size=512)
    _wire_vertex_color_multiply(bouq_wood_mat, "Col")
    _wire_vertex_color_multiply(bouq_iron_mat, "Col")

    bouq_obj.data.materials.append(bouq_wood_mat)
    bouq_obj.data.materials.append(bouq_iron_mat)
    bouq_obj.data.materials.append(bouq_books_mat)

    bouq_mask = BAKE_DIR / f"{bouq_id}_mask.png"
    bouq_bake = bake_ao_curvature_dirt(
        bouq_obj,
        out_mask_path=bouq_mask,
        mode="self",
        resolution=bake_res,
        uv1_name="UVMap_AO",
        ao_samples=10,
        ao_distance=0.60,
        aux_samples=4,
        margin=6,
        wire_gltf_occlusion=True,
        target_material_indices=[0, 1, 2],
    )
    bouq_lods = generate_lods(bouq_obj, stem=bouq_id, ratios=(0.40, 0.14))
    bouq_export_objs = [bouq_lods["LOD0"], bouq_lods["LOD1"], bouq_lods["LOD2"]]

    # ------------------------------------------------------------------
    # ASSET B: Parisian Cast-Iron & Wood Benches (`props_benches_01`)
    # ------------------------------------------------------------------
    bench_id = "props_benches_01"
    bench_mesh, bench_col_specs = _build_benches_mesh(f"{bench_id}_LOD0", layout)
    bench_obj = bpy.data.objects.new(f"{bench_id}_LOD0", bench_mesh)
    bpy.context.scene.collection.objects.link(bench_obj)

    bench_uv = ensure_dual_uvs(
        bench_obj,
        real_world_tile_m=1.1,
        ao_angle_limit_deg=66.0,
        ao_island_margin=0.015,
    )

    bench_iron_mat, _ = build_polyhaven_material(
        asset_id="metal_plate_02",
        material_name="Bench_CastIron_MorrisGreen",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(2.0, 2.0),
        tint_hex="#1c382b",
        highlight_hex="#3e614f",
        tint_tag="morris_green",
        metallic=0.64,
        roughness_range=(0.34, 0.56),
        normal_strength=0.70,
        coat_weight=0.12,
        update_credits=True,
    )
    bench_wood_mat, _ = build_polyhaven_material(
        asset_id="wood_planks",
        material_name="Bench_Timber_Slats",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.35, 1.35),
        tint_hex="#744b2c",
        highlight_hex="#9c6c46",
        tint_tag="paris_oak_bench",
        metallic=0.0,
        roughness_range=(0.34, 0.56),
        normal_strength=0.65,
        coat_weight=0.18,
        coat_roughness=0.30,
        update_credits=True,
    )

    _downscale_material_images(bench_iron_mat, rough_size=512, normal_size=512)
    _downscale_material_images(bench_wood_mat, rough_size=512)

    bench_obj.data.materials.append(bench_iron_mat)
    bench_obj.data.materials.append(bench_wood_mat)

    bench_mask = BAKE_DIR / f"{bench_id}_mask.png"
    bench_bake = bake_ao_curvature_dirt(
        bench_obj,
        out_mask_path=bench_mask,
        mode="self",
        resolution=bake_res,
        uv1_name="UVMap_AO",
        ao_samples=10,
        ao_distance=0.55,
        aux_samples=4,
        margin=6,
        wire_gltf_occlusion=True,
        target_material_indices=[0, 1],
    )
    bench_lods = generate_lods(bench_obj, stem=bench_id, ratios=(0.40, 0.14))
    bench_col_objs = [_create_collider_object(spec) for spec in bench_col_specs]
    bench_export_objs = [bench_lods["LOD0"], bench_lods["LOD1"], bench_lods["LOD2"]] + bench_col_objs

    # ------------------------------------------------------------------
    # Combined Cycles OPTIX Preview + .blend
    # ------------------------------------------------------------------
    preview_path = None
    if render_preview:
        preview_path = _render_street_props_preview(
            bouq_lods["LOD0"],
            bench_lods["LOD0"],
            layout=layout,
            out_png=PREVIEW_DIR / "street_props_preview.png",
            samples=44,
        )

    blend_path = None
    if save_blend:
        blend_path = WORK_DIR / "street_props.blend"
        blend_path.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    return [
        {
            "id": bouq_id,
            "zone": "props",
            "objects": bouq_export_objs,
            "mask_path": Path(bouq_bake["mask_path"]),
            "uv": bouq_uv,
            "polyhaven": {
                "asset_id": "wood_planks,metal_plate_02",
                "assets": [
                    {"asset_id": ph_wood["asset_id"], "name": ph_wood["name"], "url": ph_wood["url"], "license": "CC0"},
                    {"asset_id": ph_iron["asset_id"], "name": ph_iron["name"], "url": ph_iron["url"], "license": "CC0"},
                ],
                "url": ph_wood["url"],
                "license": "CC0",
            },
            "bake": bouq_bake,
            "lods": {
                "triangles": bouq_lods["triangles"],
                "ratios_actual": bouq_lods["ratios_actual"],
            },
            "impostor": None,
            "stall_count": len(stall_specs),
            "preview_png": str(preview_path) if preview_path else None,
            "blend_path": str(blend_path) if blend_path else None,
            "manifest_meta": {
                "id": bouq_id,
                "name": "Parisian Seine Bouquinistes Bookstalls (Boîtes de Bouquinistes)",
                "mapId": "notre_dame",
                "position": [0, 0, 0],
                "rotation": [0, 0, 0],
                "scale": 1,
                "alignToGround": False,
                "centerXZ": False,
                "castShadow": True,
                "receiveShadow": True,
                "envMapIntensity": 1.0,
                "replacesProceduralIds": [],
                "lodDistances": [32, 68, 120],
                "source": ph_wood["url"],
                "license": "CC0",
            },
        },
        {
            "id": bench_id,
            "zone": "props",
            "objects": bench_export_objs,
            "mask_path": Path(bench_bake["mask_path"]),
            "uv": bench_uv,
            "polyhaven": {
                "asset_id": "wood_planks,metal_plate_02",
                "assets": [
                    {"asset_id": ph_wood["asset_id"], "name": ph_wood["name"], "url": ph_wood["url"], "license": "CC0"},
                    {"asset_id": ph_iron["asset_id"], "name": ph_iron["name"], "url": ph_iron["url"], "license": "CC0"},
                ],
                "url": ph_wood["url"],
                "license": "CC0",
            },
            "bake": bench_bake,
            "lods": {
                "triangles": bench_lods["triangles"],
                "ratios_actual": bench_lods["ratios_actual"],
            },
            "impostor": None,
            "colliders": [c.name for c in bench_col_objs],
            "preview_png": str(preview_path) if preview_path else None,
            "blend_path": str(blend_path) if blend_path else None,
            "manifest_meta": {
                "id": bench_id,
                "name": "Parisian Davioud Cast-Iron & Wood Park Benches",
                "mapId": "notre_dame",
                "position": [0, 0, 0],
                "rotation": [0, 0, 0],
                "scale": 1,
                "alignToGround": False,
                "centerXZ": False,
                "castShadow": True,
                "receiveShadow": True,
                "envMapIntensity": 1.0,
                "replacesProceduralIds": [],
                "lodDistances": [28, 60, 110],
                "source": ph_wood["url"],
                "license": "CC0",
            },
        },
    ]


if __name__ == "__main__":
    from blender.lib.export import export_glb
    from blender.lib.scene_setup import reset_scene

    reset_scene(view_transform="AgX", configure_gpu=True, samples=44)
    assets = build_street_props(bake_resolution=1024, render_preview=True, save_blend=True)
    for res in assets:
        dry_glb = WORK_DIR / "dryrun_v2" / "props" / f"{res['id']}.glb"
        exp = export_glb(
            objects=res["objects"],
            out_glb=dry_glb,
            compress=True,
            mask_png_path=res["mask_path"],
            single_max_mb=8.0,
        )
        print(
            f"[street_props] DONE {res['id']} | {exp['size_mb']:.3f} MB | "
            f"LOD0/1/2={res['lods']['triangles']['LOD0']}/{res['lods']['triangles']['LOD1']}/{res['lods']['triangles']['LOD2']} | "
            f"UV1={exp['has_texcoord_1']} | maskRGB={exp['mask_rgb_preserved']} | "
            f"exts={exp['extensions_used']} | mats={[m['name'] for m in exp['materials']]} | "
            f"attrs0={exp['meshes'][0]['attributes']}"
        )
