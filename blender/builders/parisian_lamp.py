"""High-craft Parisian Haussmann cast-iron streetlamp builder (Candélabre de Paris).

Reads target lamp metadata directly from ``blender/data/world_layout.json`` (never
hard-copies coordinates), models a museum-grade 5.21 m Parisian streetlamp at local
origin (0, 0, 0) with lantern center at z = 4.65 m, applies Poly Haven 1K CC0 PBR
maps tinted to deep Parisian Morris-green cast iron (#1c382b), generates dual UVs
(UV0 meter-scale + UV1 non-overlapping bake atlas), bakes packed Cycles GPU
(R=AO, G=Curvature, B=Dirt) mask wired to ``glTF Material Output`` Occlusion,
generates LOD0 / LOD1 / LOD2 + ortho impostor, and renders a 1024x1024 multi-panel
Cycles GPU preview sheet.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

from blender.lib.bake import bake_ao_curvature_dirt
from blender.lib.gpu_setup import configure_cycles_gpu
from blender.lib.lod import generate_lods, render_ortho_impostor
from blender.lib.polyhaven import build_polyhaven_material, hex_to_linear_rgb
from blender.lib.uv import ensure_dual_uvs

REPO_ROOT = Path(__file__).resolve().parents[2]
WORLD_LAYOUT_PATH = REPO_ROOT / "blender" / "data" / "world_layout.json"
WORK_DIR = REPO_ROOT / "blender" / "work"
PREVIEW_DIR = WORK_DIR / "previews"
BAKE_DIR = WORK_DIR / "bakes"


# ---------------------------------------------------------------------------
# Pure BMesh architectural geometry primitives
# ---------------------------------------------------------------------------

def _add_lathe_profile(
    bm: bmesh.types.BMesh,
    profile: list[tuple[float, float]],
    segments: int = 32,
    mat_idx: int = 0,
    smooth: bool = True,
    cap_bottom: bool = False,
    cap_top: bool = False,
    phase_rad: float = 0.0,
    radius_mod_fn=None,
) -> list[list[bmesh.types.BMVert]]:
    """Revolve a ``[(radius, z), ...]`` profile around +Z with optional radial modulation."""
    rings: list[list[bmesh.types.BMVert]] = []
    for r, z in profile:
        ring: list[bmesh.types.BMVert] = []
        for i in range(segments):
            ang = phase_rad + (2.0 * math.pi * i) / segments
            r_eff = radius_mod_fn(r, z, ang, i) if radius_mod_fn is not None else r
            v = bm.verts.new((math.cos(ang) * r_eff, math.sin(ang) * r_eff, z))
            ring.append(v)
        rings.append(ring)

    for ri in range(len(rings) - 1):
        r0 = rings[ri]
        r1 = rings[ri + 1]
        for i in range(segments):
            j = (i + 1) % segments
            try:
                f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
                f.material_index = mat_idx
                f.smooth = smooth
            except ValueError:
                pass

    if cap_bottom and rings:
        try:
            f = bm.faces.new(list(reversed(rings[0])))
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass

    if cap_top and rings:
        try:
            f = bm.faces.new(rings[-1])
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass

    return rings


def _add_beveled_strut(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    width: float,
    depth: float,
    mat_idx: int = 0,
    smooth: bool = False,
) -> None:
    """Create a tapered or straight rectangular wrought-iron bar from ``p0`` to ``p1``."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-5:
        return
    t = axis / length
    # Radial outward reference for stable orientation around Z axis
    mid = (p0 + p1) * 0.5
    rad = Vector((mid.x, mid.y, 0.0))
    if rad.length < 1e-4:
        rad = Vector((1.0, 0.0, 0.0))
    else:
        rad.normalize()
    side = t.cross(rad)
    if side.length < 1e-4:
        side = Vector((0.0, 1.0, 0.0))
    else:
        side.normalize()
    out = side.cross(t).normalized()

    hw = width * 0.5
    hd = depth * 0.5
    offsets = [
        (-hw, -hd),
        (hw, -hd),
        (hw, hd),
        (-hw, hd),
    ]
    r0 = [bm.verts.new(p0 + side * ox + out * oy) for ox, oy in offsets]
    r1 = [bm.verts.new(p1 + side * ox + out * oy) for ox, oy in offsets]
    for i in range(4):
        j = (i + 1) % 4
        f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
        f.material_index = mat_idx
        f.smooth = smooth
    for cap in (list(reversed(r0)), r1):
        f = bm.faces.new(cap)
        f.material_index = mat_idx
        f.smooth = False


def _add_swept_curve_tube(
    bm: bmesh.types.BMesh,
    points: list[Vector],
    radii: list[tuple[float, float]],
    radial_dir_xy: Vector,
    profile_sides: int = 8,
    mat_idx: int = 0,
    smooth: bool = True,
) -> None:
    """Sweep an elliptical/chamfered wrought-iron cross section along a 3D spine in a vertical radial plane."""
    if len(points) < 2:
        return
    rad_xy = Vector((radial_dir_xy.x, radial_dir_xy.y, 0.0)).normalized()
    tangent_xy = Vector((-rad_xy.y, rad_xy.x, 0.0))

    rings: list[list[bmesh.types.BMVert]] = []
    n = len(points)
    for idx, pt in enumerate(points):
        if idx == 0:
            tan = (points[1] - points[0]).normalized()
        elif idx == n - 1:
            tan = (points[-1] - points[-2]).normalized()
        else:
            tan = (points[idx + 1] - points[idx - 1]).normalized()
        in_plane_n = tangent_xy.cross(tan).normalized()
        rx, ry = radii[idx]
        ring = []
        for s in range(profile_sides):
            ang = (2.0 * math.pi * s) / profile_sides + math.pi / profile_sides
            # Slightly squared chamfered wrought-iron profile
            ca, sa = math.cos(ang), math.sin(ang)
            v = bm.verts.new(pt + tangent_xy * (ca * rx) + in_plane_n * (sa * ry))
            ring.append(v)
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(profile_sides):
            s2 = (s + 1) % profile_sides
            try:
                f = bm.faces.new((r0[s], r0[s2], r1[s2], r1[s]))
                f.material_index = mat_idx
                f.smooth = smooth
            except ValueError:
                pass
    for cap in (list(reversed(rings[0])), rings[-1]):
        try:
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass


def _cubic_bezier(p0: Vector, p1: Vector, p2: Vector, p3: Vector, t: float) -> Vector:
    u = 1.0 - t
    return (u ** 3) * p0 + 3.0 * (u ** 2) * t * p1 + 3.0 * u * (t ** 2) * p2 + (t ** 3) * p3


def _build_parisian_lamp_mesh(
    name: str,
    total_height: float = 5.21,
    lantern_center_z: float = 4.65,
) -> bpy.types.Mesh:
    """Construct the complete multi-material Parisian Haussmann cast-iron streetlamp BMesh.

    Material slots:
        0: Cast iron (deep Parisian Morris green)
        1: Frosted warm lantern glass panes
        2: Warm luminous gas-mantle filament core
    """
    scale_z = total_height / 5.21
    bm = bmesh.new()

    def sz(z: float) -> float:
        return z * scale_z

    # ------------------------------------------------------------------
    # 1. OCTAGONAL STEPPED PLINTH BASE (0.00m -> 0.32m)
    # ------------------------------------------------------------------
    plinth_profile = [
        (0.245, sz(0.000)),
        (0.245, sz(0.048)),
        (0.236, sz(0.062)),
        (0.222, sz(0.068)),
        (0.218, sz(0.088)),
        (0.205, sz(0.102)),
        (0.202, sz(0.232)),
        (0.218, sz(0.246)),
        (0.222, sz(0.268)),
        (0.205, sz(0.285)),
        (0.184, sz(0.305)),
        (0.172, sz(0.320)),
    ]
    _add_lathe_profile(
        bm,
        plinth_profile,
        segments=8,
        mat_idx=0,
        smooth=False,
        cap_bottom=True,
        cap_top=False,
        phase_rad=math.pi / 8.0,
    )

    # 8 recessed/framed relief plaques on the octagonal plinth faces
    for k in range(8):
        ang = (2.0 * math.pi * k) / 8.0
        dir_r = Vector((math.cos(ang), math.sin(ang), 0.0))
        tan_r = Vector((-math.sin(ang), math.cos(ang), 0.0))
        r_face = 0.191
        hw = 0.056
        z0, z1 = sz(0.118), sz(0.218)
        depth_out = 0.014
        base_pts = [
            dir_r * r_face - tan_r * hw + Vector((0, 0, z0)),
            dir_r * r_face + tan_r * hw + Vector((0, 0, z0)),
            dir_r * r_face + tan_r * hw + Vector((0, 0, z1)),
            dir_r * r_face - tan_r * hw + Vector((0, 0, z1)),
        ]
        top_pts = [
            p + dir_r * depth_out + (Vector((0, 0, 0.008)) if i < 2 else Vector((0, 0, -0.008)))
            + (tan_r * 0.008 if i in (0, 3) else -tan_r * 0.008)
            for i, p in enumerate(base_pts)
        ]
        bv = [bm.verts.new(p) for p in base_pts]
        tv = [bm.verts.new(p) for p in top_pts]
        for i in range(4):
            j = (i + 1) % 4
            f = bm.faces.new((bv[i], bv[j], tv[j], tv[i]))
            f.material_index = 0
            f.smooth = False
        f_front = bm.faces.new(tv)
        f_front.material_index = 0
        f_front.smooth = False

    # ------------------------------------------------------------------
    # 2. ORNATE FLARED ACANTHUS CAST-IRON PEDESTAL (0.315m -> 1.24m)
    # ------------------------------------------------------------------
    pedestal_profile = [
        (0.174, sz(0.315)),
        (0.186, sz(0.332)),
        (0.188, sz(0.352)),  # lower torus ring
        (0.172, sz(0.372)),
        (0.182, sz(0.415)),
        (0.194, sz(0.495)),  # acanthus belly swell
        (0.190, sz(0.575)),
        (0.174, sz(0.675)),
        (0.156, sz(0.790)),
        (0.140, sz(0.915)),
        (0.128, sz(1.015)),
        (0.136, sz(1.045)),  # collar molding
        (0.148, sz(1.072)),
        (0.146, sz(1.094)),
        (0.128, sz(1.116)),
        (0.122, sz(1.148)),
        (0.136, sz(1.175)),  # pedestal capital lip
        (0.138, sz(1.198)),
        (0.120, sz(1.220)),
        (0.116, sz(1.245)),
    ]
    _add_lathe_profile(bm, pedestal_profile, segments=28, mat_idx=0, smooth=True)

    # 8 sculpted vertical acanthus leaf ribs curving along the pedestal belly
    rib_spine_rz = [
        (0.172, sz(0.378)),
        (0.196, sz(0.455)),
        (0.204, sz(0.545)),
        (0.192, sz(0.665)),
        (0.168, sz(0.805)),
        (0.146, sz(0.945)),
        (0.132, sz(1.022)),
    ]
    rib_radii = [
        (0.014, 0.008),
        (0.022, 0.015),
        (0.023, 0.016),
        (0.020, 0.014),
        (0.016, 0.012),
        (0.013, 0.009),
        (0.008, 0.005),
    ]
    for k in range(8):
        ang = (2.0 * math.pi * k) / 8.0 + math.pi / 8.0
        dir_r = Vector((math.cos(ang), math.sin(ang), 0.0))
        pts = [dir_r * r + Vector((0.0, 0.0, z)) for r, z in rib_spine_rz]
        _add_swept_curve_tube(bm, pts, rib_radii, dir_r, profile_sides=6, mat_idx=0, smooth=True)

    # 4 classical embossed Parisian oval medallions with beveled outer frame & domed boss (z = 0.78m)
    for k in range(4):
        ang = (2.0 * math.pi * k) / 4.0
        dir_r = Vector((math.cos(ang), math.sin(ang), 0.0))
        tan_r = Vector((-math.sin(ang), math.cos(ang), 0.0))
        center = dir_r * 0.150 + Vector((0.0, 0.0, sz(0.77)))
        sides = 14
        # 4 stepped concentric oval rings (base -> outer bevel rim -> inner groove -> domed boss -> tip)
        ring_specs = [
            (1.00, 0.000),
            (0.94, 0.011),
            (0.76, 0.008),
            (0.62, 0.017),
            (0.26, 0.020),
        ]
        rings_m = []
        for sc, out_d in ring_specs:
            ring_v = []
            for s in range(sides):
                a = (2.0 * math.pi * s) / sides
                dx = math.cos(a) * 0.042 * sc
                dz = math.sin(a) * 0.068 * sc
                # Follow subtle pedestal taper slope
                r_follow = out_d - dz * 0.12
                ring_v.append(bm.verts.new(center + dir_r * r_follow + tan_r * dx + Vector((0, 0, dz))))
            rings_m.append(ring_v)
        for ri in range(len(rings_m) - 1):
            for s in range(sides):
                s2 = (s + 1) % sides
                f = bm.faces.new((rings_m[ri][s], rings_m[ri][s2], rings_m[ri + 1][s2], rings_m[ri + 1][s]))
                f.material_index = 0
                f.smooth = True
        center_tip = bm.verts.new(center + dir_r * 0.021)
        for s in range(sides):
            s2 = (s + 1) % sides
            f = bm.faces.new((rings_m[-1][s], rings_m[-1][s2], center_tip))
            f.material_index = 0
            f.smooth = True

    # ------------------------------------------------------------------
    # 3. 16-FLUTE TAPERED PARISIAN COLUMN SHAFT (1.24m -> 3.92m)
    # ------------------------------------------------------------------
    # Lower torus transition into shaft
    shaft_base_profile = [
        (0.118, sz(1.240)),
        (0.126, sz(1.262)),
        (0.125, sz(1.284)),
        (0.114, sz(1.305)),
        (0.112, sz(1.325)),
    ]
    _add_lathe_profile(bm, shaft_base_profile, segments=32, mat_idx=0, smooth=True)

    # Fluted column body (split at mid-shaft collar ring around z=2.50m)
    def _build_fluted_section(z_start: float, z_end: float, r_start: float, r_end: float, steps: int = 10):
        flute_count = 16
        segs = flute_count * 4  # 64 segments -> clean concave flute channel per 4 verts
        prof = []
        for si in range(steps + 1):
            t = si / steps
            z = z_start + (z_end - z_start) * t
            r = r_start + (r_end - r_start) * t
            prof.append((r, z))

        def flute_mod(r: float, z: float, ang: float, _idx: int) -> float:
            # Taper flute depth smoothly to 0 at top & bottom flute stops
            t = (z - z_start) / max(z_end - z_start, 1e-4)
            end_env = min(1.0, min(t / 0.08, (1.0 - t) / 0.08))
            wave = 0.5 - 0.5 * math.cos(flute_count * ang)  # 0 at ridge, 1 at trough
            # Sharpened concave valley profile
            concave = wave ** 1.35
            depth = r * 0.068 * end_env
            return r - depth * concave

        _add_lathe_profile(bm, prof, segments=segs, mat_idx=0, smooth=True, radius_mod_fn=flute_mod)

    _build_fluted_section(sz(1.322), sz(2.440), 0.112, 0.091, steps=8)

    # Mid-shaft ornamental astragal band & double bead rings (2.43m -> 2.61m)
    mid_collar_profile = [
        (0.091, sz(2.435)),
        (0.104, sz(2.452)),
        (0.106, sz(2.468)),
        (0.096, sz(2.482)),
        (0.100, sz(2.505)),
        (0.100, sz(2.545)),
        (0.095, sz(2.565)),
        (0.105, sz(2.580)),
        (0.103, sz(2.596)),
        (0.089, sz(2.612)),
    ]
    _add_lathe_profile(bm, mid_collar_profile, segments=28, mat_idx=0, smooth=True)

    _build_fluted_section(sz(2.608), sz(3.755), 0.089, 0.070, steps=8)

    # Upper necking rings & flared capital bell (3.75m -> 4.24m)
    capital_profile = [
        (0.070, sz(3.750)),
        (0.084, sz(3.770)),
        (0.086, sz(3.790)),
        (0.073, sz(3.810)),
        (0.072, sz(3.860)),
        (0.086, sz(3.888)),
        (0.089, sz(3.912)),
        (0.076, sz(3.935)),
        (0.084, sz(3.985)),
        (0.102, sz(4.055)),
        (0.128, sz(4.125)),
        (0.156, sz(4.185)),
        (0.178, sz(4.215)),
        (0.184, sz(4.236)),
        (0.155, sz(4.245)),
    ]
    _add_lathe_profile(bm, capital_profile, segments=24, mat_idx=0, smooth=True, cap_top=True)

    # ------------------------------------------------------------------
    # 4. 3 ORNATE WROUGHT-IRON S-SCROLL CONSOLE BRACKETS (3.74m -> 4.26m)
    # ------------------------------------------------------------------
    # Aligned with alternating corners of the hexagonal lantern (0, 120, 240 deg)
    for k in range(3):
        ang = (2.0 * math.pi * k) / 3.0
        dir_r = Vector((math.cos(ang), math.sin(ang), 0.0))

        # Main sweeping baroque S-scroll from neck to under lantern gallery
        c0 = dir_r * 0.076 + Vector((0, 0, sz(3.77)))
        c1 = dir_r * 0.165 + Vector((0, 0, sz(3.80)))
        c2 = dir_r * 0.275 + Vector((0, 0, sz(4.06)))
        c3 = dir_r * 0.192 + Vector((0, 0, sz(4.235)))
        pts = [_cubic_bezier(c0, c1, c2, c3, t / 14.0) for t in range(15)]
        rads = [
            (0.011 + 0.004 * math.sin(math.pi * t / 14.0), 0.016 + 0.005 * math.sin(math.pi * t / 14.0))
            for t in range(15)
        ]
        _add_swept_curve_tube(bm, pts, rads, dir_r, profile_sides=6, mat_idx=0, smooth=True)

        # Lower decorative spiral curl accent tucked under the main scroll
        v0 = dir_r * 0.145 + Vector((0, 0, sz(3.88)))
        v1 = dir_r * 0.235 + Vector((0, 0, sz(3.89)))
        v2 = dir_r * 0.255 + Vector((0, 0, sz(3.99)))
        v3 = dir_r * 0.195 + Vector((0, 0, sz(4.01)))
        v_pts = [_cubic_bezier(v0, v1, v2, v3, t / 10.0) for t in range(11)]
        v_rads = [(0.009 * (1.0 - 0.35 * t / 10.0), 0.011 * (1.0 - 0.35 * t / 10.0)) for t in range(11)]
        _add_swept_curve_tube(bm, v_pts, v_rads, dir_r, profile_sides=6, mat_idx=0, smooth=True)

    # ------------------------------------------------------------------
    # 5. HEXAGONAL PARISIAN LANTERN CAGE (4.22m -> 4.92m, center ~4.65m)
    # ------------------------------------------------------------------
    z_bot_frame = sz(4.245)
    z_top_frame = sz(4.885)
    r_bot_hex = 0.192
    r_top_hex = 0.322

    # Bottom hexagonal wrought-iron gallery sill ring
    bot_gallery_profile = [
        (0.175, sz(4.215)),
        (0.208, sz(4.230)),
        (0.214, sz(4.252)),
        (0.198, sz(4.272)),
        (0.180, sz(4.278)),
    ]
    _add_lathe_profile(bm, bot_gallery_profile, segments=6, mat_idx=0, smooth=False, cap_bottom=True, cap_top=True)

    # 6 corner drop-finials hanging below the lantern sill corners
    for k in range(6):
        ang = (2.0 * math.pi * k) / 6.0
        cx, cy = math.cos(ang) * 0.200, math.sin(ang) * 0.200
        fin_prof = [
            (0.014, sz(4.220)),
            (0.018, sz(4.200)),
            (0.012, sz(4.182)),
            (0.016, sz(4.165)),
            (0.003, sz(4.132)),
        ]
        rings = []
        for fr, fz in fin_prof:
            ring = [
                bm.verts.new((cx + math.cos(2 * math.pi * i / 8) * fr, cy + math.sin(2 * math.pi * i / 8) * fr, fz))
                for i in range(8)
            ]
            rings.append(ring)
        for ri in range(len(rings) - 1):
            for i in range(8):
                j = (i + 1) % 8
                f = bm.faces.new((rings[ri][i], rings[ri][j], rings[ri + 1][j], rings[ri + 1][i]))
                f.material_index = 0
                f.smooth = True

    # 6 slender corner mullions + mid-crown horizontal braces + 6 inset frosted glass panes
    bot_corners = [
        Vector((math.cos(2 * math.pi * k / 6) * r_bot_hex, math.sin(2 * math.pi * k / 6) * r_bot_hex, z_bot_frame))
        for k in range(6)
    ]
    top_corners = [
        Vector((math.cos(2 * math.pi * k / 6) * r_top_hex, math.sin(2 * math.pi * k / 6) * r_top_hex, z_top_frame))
        for k in range(6)
    ]

    for k in range(6):
        k2 = (k + 1) % 6
        # Slender flared wrought-iron corner mullion
        _add_beveled_strut(bm, bot_corners[k], top_corners[k], width=0.018, depth=0.020, mat_idx=0, smooth=False)

        # Lower & upper decorative sill/frieze horizontal crossbars
        p_low_0 = bot_corners[k].lerp(top_corners[k], 0.08)
        p_low_1 = bot_corners[k2].lerp(top_corners[k2], 0.08)
        _add_beveled_strut(bm, p_low_0, p_low_1, width=0.013, depth=0.015, mat_idx=0, smooth=False)

        p_hi_0 = bot_corners[k].lerp(top_corners[k], 0.86)
        p_hi_1 = bot_corners[k2].lerp(top_corners[k2], 0.86)
        _add_beveled_strut(bm, p_hi_0, p_hi_1, width=0.014, depth=0.016, mat_idx=0, smooth=False)

        # Delicate corner crown cresting spirelet above each upper cornice corner
        spire_base = top_corners[k] + Vector((0, 0, sz(0.055)))
        spire_tip = top_corners[k] * 1.07 + Vector((0, 0, sz(0.115)))
        spire_tip.z = sz(4.995)
        _add_beveled_strut(bm, spire_base, spire_tip, width=0.011, depth=0.011, mat_idx=0, smooth=False)

        # Inset frosted glass pane (slightly inset inward from iron mullions, double-sided thickness 5mm)
        inset = 0.935
        g_b0 = Vector((bot_corners[k].x * inset, bot_corners[k].y * inset, z_bot_frame + sz(0.022)))
        g_b1 = Vector((bot_corners[k2].x * inset, bot_corners[k2].y * inset, z_bot_frame + sz(0.022)))
        g_t1 = Vector((top_corners[k2].x * inset, top_corners[k2].y * inset, z_top_frame - sz(0.015)))
        g_t0 = Vector((top_corners[k].x * inset, top_corners[k].y * inset, z_top_frame - sz(0.015)))

        # Outer & inner glass faces (thin physical pane)
        pane_n = (g_b1 - g_b0).cross(g_t0 - g_b0).normalized()
        thick = 0.004
        vo = [bm.verts.new(p) for p in (g_b0, g_b1, g_t1, g_t0)]
        vi = [bm.verts.new(p - pane_n * thick) for p in (g_b0, g_b1, g_t1, g_t0)]
        f_out = bm.faces.new(vo)
        f_out.material_index = 1
        f_out.smooth = False
        f_in = bm.faces.new(list(reversed(vi)))
        f_in.material_index = 1
        f_in.smooth = False

    # Central gas-pipe riser & luminous gas-mantle filament centered at exact lantern_center_z (4.65m)
    riser_profile = [
        (0.026, sz(4.245)),
        (0.022, sz(4.290)),
        (0.014, sz(4.320)),
        (0.013, sz(4.500)),
        (0.036, sz(4.535)),  # brass burner gallery cup
        (0.044, sz(4.552)),
        (0.028, sz(4.565)),
    ]
    _add_lathe_profile(bm, riser_profile, segments=12, mat_idx=0, smooth=True, cap_top=True)

    # Warm luminous gas-mantle bulb centered at lantern_center_z
    z_fil = lantern_center_z * scale_z if abs(total_height - 5.21) > 0.01 else lantern_center_z
    filament_profile = [
        (0.020, z_fil - 0.088),
        (0.048, z_fil - 0.064),
        (0.068, z_fil - 0.018),
        (0.072, z_fil + 0.022),
        (0.056, z_fil + 0.062),
        (0.028, z_fil + 0.088),
        (0.004, z_fil + 0.098),
    ]
    _add_lathe_profile(bm, filament_profile, segments=16, mat_idx=2, smooth=True, cap_bottom=True, cap_top=True)

    # ------------------------------------------------------------------
    # 6. STEPPED PAGODA-LIKE HEXAGONAL HOOD & TURNED SPIRE FINIAL (4.86m -> 5.21m)
    # ------------------------------------------------------------------
    hood_profile = [
        (0.312, sz(4.865)),
        (0.352, sz(4.888)),
        (0.376, sz(4.918)),  # overhanging Parisian eave cornice
        (0.368, sz(4.938)),
        (0.326, sz(4.950)),
        (0.258, sz(4.985)),  # graceful concave pagoda bell roof
        (0.188, sz(5.025)),
        (0.132, sz(5.060)),
        (0.092, sz(5.084)),  # upper vent collar base
        (0.102, sz(5.098)),
        (0.088, sz(5.118)),
        (0.056, sz(5.134)),
    ]
    _add_lathe_profile(bm, hood_profile, segments=6, mat_idx=0, smooth=False, cap_bottom=True, cap_top=True)

    # 6 raised corner hip ribs along the hexagonal pagoda roof
    for k in range(6):
        ang = (2.0 * math.pi * k) / 6.0
        dir_r = Vector((math.cos(ang), math.sin(ang), 0.0))
        r_pts = [
            dir_r * 0.368 + Vector((0, 0, sz(4.932))),
            dir_r * 0.264 + Vector((0, 0, sz(4.986))),
            dir_r * 0.172 + Vector((0, 0, sz(5.036))),
            dir_r * 0.096 + Vector((0, 0, sz(5.086))),
        ]
        r_rads = [(0.008, 0.010), (0.007, 0.009), (0.006, 0.008), (0.005, 0.006)]
        _add_swept_curve_tube(bm, r_pts, r_rads, dir_r, profile_sides=4, mat_idx=0, smooth=False)

    # Turned Parisian finial orb & pointed spire terminating cleanly at exact z = 5.21m
    finial_profile = [
        (0.056, sz(5.130)),
        (0.032, sz(5.140)),
        (0.038, sz(5.154)),  # finial orb
        (0.036, sz(5.168)),
        (0.018, sz(5.180)),
        (0.010, sz(5.196)),
        (0.002, sz(5.210)),  # exact 5.21m tip!
    ]
    _add_lathe_profile(bm, finial_profile, segments=14, mat_idx=0, smooth=True, cap_top=True)

    # Triangulate any N-gons (>4 verts) so MikkTSpace tangents compute cleanly with zero warnings
    ngons = [f for f in bm.faces if len(f.verts) > 4]
    if ngons:
        bmesh.ops.triangulate(bm, faces=ngons)

    # Finalize clean manifold normals
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.validate(clean_customdata=False)
    mesh.update()
    return mesh


# ---------------------------------------------------------------------------
# Glass & Warm Filament Materials (glTF 2.0 compliant)
# ---------------------------------------------------------------------------

def _create_lantern_glass_material() -> bpy.types.Material:
    mat = bpy.data.materials.new("ParisianLamp_Glass")
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (1.0, 0.94, 0.82, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = 0.14
    bsdf.inputs["IOR"].default_value = 1.50
    bsdf.inputs["Alpha"].default_value = 0.24
    if "Emission Color" in bsdf.inputs:
        bsdf.inputs["Emission Color"].default_value = (1.0, 0.72, 0.34, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 0.28
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.65
    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
    if hasattr(mat, "blend_method"):
        try:
            mat.blend_method = "BLEND"
        except Exception:
            pass
    return mat


def _create_lantern_filament_material() -> bpy.types.Material:
    mat = bpy.data.materials.new("ParisianLamp_Filament")
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (1.0, 0.93, 0.74, 1.0)
    bsdf.inputs["Roughness"].default_value = 0.25
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Emission Color" in bsdf.inputs:
        r, g, b = hex_to_linear_rgb("#ffae52")
        bsdf.inputs["Emission Color"].default_value = (r, g, b, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 5.5
    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
    return mat


# ---------------------------------------------------------------------------
# Cycles GPU Multi-Panel Preview Sheet (1024x1024)
# ---------------------------------------------------------------------------

def _look_at_rotation(cam_pos: Vector, target: Vector) -> Matrix:
    direction = (target - cam_pos).normalized()
    return direction.to_track_quat("-Z", "Y").to_euler()


def _render_preview_sheet(
    lamp_obj: bpy.types.Object,
    out_png: Path,
    samples: int = 48,
) -> Path:
    """Render a 1024x1024 Cycles GPU OPTIX architectural presentation sheet:
    - Left (576x1024): Full 5.21 m streetlamp 3/4 view on Parisian granite plinth disc
    - Top-right (448x512): Macro close-up of hexagonal lantern cage, scrolls, glass & finial
    - Bottom-right (448x512): Macro close-up of octagonal plinth, acanthus ribs, medallion & flutes
    """
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene

    prev_hide = {o: o.hide_render for o in bpy.data.objects}
    prev_cam = scene.camera
    prev_world = scene.world

    # Show ONLY LOD0 during preview render
    for o in bpy.data.objects:
        o.hide_render = o != lamp_obj

    created_objs: list[bpy.types.Object] = []
    created_data = []

    # Ground granite studio plinth disc
    bpy.ops.mesh.primitive_cylinder_add(vertices=48, radius=1.8, depth=0.06, location=(0.0, 0.0, -0.03))
    floor_obj = bpy.context.active_object
    floor_obj.name = "_PreviewGraniteFloor"
    floor_mat = bpy.data.materials.new("_PreviewGraniteMat")
    nt_f = floor_mat.node_tree
    nt_f.nodes.clear()
    out_f = nt_f.nodes.new("ShaderNodeOutputMaterial")
    bsdf_f = nt_f.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_f.inputs["Base Color"].default_value = (0.14, 0.135, 0.125, 1.0)
    bsdf_f.inputs["Roughness"].default_value = 0.72
    nt_f.links.new(bsdf_f.outputs["BSDF"], out_f.inputs["Surface"])
    floor_obj.data.materials.append(floor_mat)
    created_objs.append(floor_obj)

    # Warm Parisian Golden Hour gradient World backdrop
    preview_world = bpy.data.worlds.new("_PreviewWorld")
    nt_w = preview_world.node_tree
    nt_w.nodes.clear()
    out_w = nt_w.nodes.new("ShaderNodeOutputWorld")
    bg_w = nt_w.nodes.new("ShaderNodeBackground")
    tex_coord = nt_w.nodes.new("ShaderNodeTexCoord")
    sep_z = nt_w.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt_w.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.28, 0.21, 0.16, 1.0)  # warm Parisian limestone horizon
    ramp.color_ramp.elements[1].position = 0.45
    ramp.color_ramp.elements[1].color = (0.14, 0.20, 0.30, 1.0)  # early-summer cobalt twilight sky
    nt_w.links.new(tex_coord.outputs["Generated"], sep_z.inputs["Vector"])
    nt_w.links.new(sep_z.outputs["Z"], ramp.inputs["Fac"])
    nt_w.links.new(ramp.outputs["Color"], bg_w.inputs["Color"])
    bg_w.inputs["Strength"].default_value = 1.15
    nt_w.links.new(bg_w.outputs["Background"], out_w.inputs["Surface"])
    scene.world = preview_world

    # Studio 3-point Parisian Golden Hour lighting + real lantern PointLight
    def _add_light(name, ltype, loc, rot_deg, energy, color, size=None):
        ld = bpy.data.lights.new(name, type=ltype)
        ld.energy = energy
        ld.color = color
        if size is not None and hasattr(ld, "size"):
            ld.size = size
        if ltype == "SUN" and hasattr(ld, "angle"):
            ld.angle = math.radians(2.2)
        lo = bpy.data.objects.new(name, ld)
        scene.collection.objects.link(lo)
        lo.location = loc
        lo.rotation_euler = tuple(math.radians(a) for a in rot_deg)
        created_objs.append(lo)
        created_data.append(ld)
        return lo

    # Low warm raking Golden Hour sun
    _add_light("_PrevSunKey", "SUN", (0, 0, 8), (74.0, 6.0, -48.0), 4.8, (1.0, 0.78, 0.52))
    # Cool sky rim/fill area light to reveal deep Morris-green cast-iron contours
    _add_light("_PrevSkyFill", "AREA", (-4.5, -2.5, 4.2), (62.0, 0.0, -62.0), 320.0, (0.72, 0.85, 1.0), size=3.5)
    # Crisp grazing rim light from behind-right
    _add_light("_PrevRim", "AREA", (3.2, 4.2, 3.8), (70.0, 0.0, 142.0), 260.0, (1.0, 0.88, 0.72), size=2.2)
    # Warm practical bulb light right inside lantern center (z = 4.65m)
    _add_light("_PrevLanternPt", "POINT", (0.0, 0.0, 4.65), (0, 0, 0), 85.0, (1.0, 0.70, 0.32), size=0.08)

    cam_data = bpy.data.cameras.new("_PreviewCam")
    cam_data.lens = 58.0
    cam_obj = bpy.data.objects.new("_PreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    created_objs.append(cam_obj)
    created_data.append(cam_data)
    scene.camera = cam_obj

    configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100

    tmp_full = out_png.parent / "_tmp_lamp_full.png"
    tmp_top = out_png.parent / "_tmp_lamp_lantern.png"
    tmp_bot = out_png.parent / "_tmp_lamp_base.png"

    shots = [
        # Full figure 3/4 view (576 x 1024) — full 0.0m..5.21m with clean top & bottom framing
        (tmp_full, 576, 1024, 46.0, Vector((3.45, -7.25, 2.75)), Vector((0.0, 0.0, 2.60))),
        # Lantern + S-scroll brackets + pagoda roof + finial tip close-up (448 x 512)
        (tmp_top, 448, 512, 54.0, Vector((1.35, -2.05, 4.58)), Vector((0.0, 0.0, 4.54))),
        # Octagonal ground plinth + acanthus ribs + embossed oval medallion + flutes close-up (448 x 512)
        (tmp_bot, 448, 512, 52.0, Vector((1.28, -1.92, 0.76)), Vector((0.0, 0.0, 0.68))),
    ]

    try:
        for path, w, h, lens, cam_pos, tgt in shots:
            cam_data.lens = lens
            cam_obj.location = cam_pos
            cam_obj.rotation_euler = _look_at_rotation(cam_pos, tgt)
            scene.render.resolution_x = w
            scene.render.resolution_y = h
            scene.render.filepath = str(path)
            bpy.ops.render.render(write_still=True)

        # Stitch 3 tiles into crisp 1024x1024 sheet (Blender bottom-up Y image convention!)
        def _load_rgba(p: Path, w: int, h: int) -> np.ndarray:
            img = bpy.data.images.load(str(p), check_existing=False)
            arr = np.empty(w * h * 4, dtype=np.float32)
            img.pixels.foreach_get(arr)
            bpy.data.images.remove(img)
            return arr.reshape((h, w, 4))

        im_full = _load_rgba(tmp_full, 576, 1024)
        im_top = _load_rgba(tmp_top, 448, 512)
        im_bot = _load_rgba(tmp_bot, 448, 512)

        canvas = np.ones((1024, 1024, 4), dtype=np.float32)
        canvas[:, :576, :] = im_full
        # Bottom-up coordinates: rows 0..512 = bottom-right (pedestal), rows 512..1024 = top-right (lantern)
        canvas[0:512, 576:1024, :] = im_bot
        canvas[512:1024, 576:1024, :] = im_top

        # Crisp 2px dark framing dividers
        divider = np.array([0.08, 0.09, 0.10, 1.0], dtype=np.float32)
        canvas[:, 575:577, :] = divider
        canvas[511:513, 576:1024, :] = divider

        comp = bpy.data.images.new("_PreviewComposite", width=1024, height=1024, alpha=False, float_buffer=False)
        comp.colorspace_settings.name = "Non-Color"  # Preserve already view-transformed sRGB PNG values 1:1
        comp.pixels.foreach_set(canvas.ravel())
        comp.filepath_raw = str(out_png)
        comp.file_format = "PNG"
        comp.save()
        bpy.data.images.remove(comp)
    finally:
        for tmp in (tmp_full, tmp_top, tmp_bot):
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass
        scene.camera = prev_cam
        scene.world = prev_world
        for o in created_objs:
            if o.name in bpy.data.objects:
                bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.materials.remove(floor_mat)
        bpy.data.worlds.remove(preview_world)
        for o, hr in prev_hide.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass

    return out_png


# ---------------------------------------------------------------------------
# Public Builder Entrypoint
# ---------------------------------------------------------------------------

def load_lamp_spec(lamp_id: str = "plaza_lamp_01", layout_path: Path = WORLD_LAYOUT_PATH) -> dict:
    """Read target lamp metadata dynamically from ``blender/data/world_layout.json``."""
    if not layout_path.exists():
        raise FileNotFoundError(
            f"Missing {layout_path}. Export live layout from the game (?dev=1) before building!"
        )
    data = json.loads(layout_path.read_text(encoding="utf-8"))
    lamps = data.get("lamps", [])
    for lamp in lamps:
        if lamp.get("id") == lamp_id:
            return lamp
    raise KeyError(f"Lamp id {lamp_id!r} not found in {layout_path} (available: {[l.get('id') for l in lamps]})")


def build_parisian_lamp(
    lamp_id: str = "plaza_lamp_01",
    polyhaven_asset_id: str = "metal_plate_02",
    bake_resolution: int | None = None,
    render_preview: bool = True,
    render_impostor: bool = True,
    save_blend: bool = True,
    layout_path: Path = WORLD_LAYOUT_PATH,
) -> dict:
    """Build hero Parisian Haussmann streetlamp with PBR, Cycles GPU mask bake, LOD0/1/2 & preview."""
    lamp_spec = load_lamp_spec(lamp_id=lamp_id, layout_path=layout_path)
    total_height = float(lamp_spec.get("height", 5.21))
    lantern_y = float(lamp_spec.get("lanternY", 4.65))

    # 1. Construct detailed architectural BMesh at ground origin (0, 0, 0)
    mesh = _build_parisian_lamp_mesh(
        name=f"{lamp_id}_LOD0",
        total_height=total_height,
        lantern_center_z=lantern_y,
    )
    lod0_obj = bpy.data.objects.new(f"{lamp_id}_LOD0", mesh)
    bpy.context.scene.collection.objects.link(lod0_obj)
    lod0_obj.location = (0.0, 0.0, 0.0)

    # 2. Dual UVs: UV0 real-world meter scale (0.85m tile for crisp cast-iron grain) + UV1 non-overlapping bake atlas
    uv_report = ensure_dual_uvs(
        lod0_obj,
        real_world_tile_m=0.85,
        ao_angle_limit_deg=66.0,
        ao_island_margin=0.025,
    )

    # 3. Materials: Poly Haven 1K CC0 metal tinted to authentic Parisian Morris-green cast iron + glass + filament
    iron_mat, ph_meta = build_polyhaven_material(
        asset_id=polyhaven_asset_id,
        material_name="ParisianCastIron_MorrisGreen",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.0, 1.0),
        tint_hex="#1c382b",
        highlight_hex="#406352",
        tint_tag="morris_green",
        metallic=0.62,
        roughness_range=(0.34, 0.56),
        normal_strength=0.72,
        coat_weight=0.12,
        coat_roughness=0.35,
        update_credits=True,
    )
    glass_mat = _create_lantern_glass_material()
    filament_mat = _create_lantern_filament_material()

    lod0_obj.data.materials.append(iron_mat)
    lod0_obj.data.materials.append(glass_mat)
    lod0_obj.data.materials.append(filament_mat)

    # 4. Cycles GPU Baking on UV1 (UVMap_AO): R=AO, G=Curvature, B=Dirt -> wired to glTF Occlusion on cast-iron slot 0
    BAKE_DIR.mkdir(parents=True, exist_ok=True)
    mask_path = BAKE_DIR / f"{lamp_id}_mask.png"
    bake_report = bake_ao_curvature_dirt(
        lod0_obj,
        out_mask_path=mask_path,
        mode="self",
        resolution=bake_resolution,
        uv1_name="UVMap_AO",
        ao_samples=12,
        ao_distance=0.65,
        aux_samples=6,
        margin=8,
        wire_gltf_occlusion=True,
        target_material_indices=[0],  # Wire occlusion mask onto cast-iron slot 0
    )

    # 5. Generate LOD0 / LOD1 (~40%) / LOD2 (~12%)
    lod_report = generate_lods(lod0_obj, stem=lamp_id, ratios=(0.40, 0.12))

    # 6. Render transparent orthographic impostor billboard card
    impostor_report = None
    export_objects = [lod_report["LOD0"], lod_report["LOD1"], lod_report["LOD2"]]
    if render_impostor:
        impostor_png = PREVIEW_DIR / f"{lamp_id}_impostor.png"
        impostor_report = render_ortho_impostor(
            lod_report["LOD0"],
            out_png=impostor_png,
            size=512,
            samples=48,
            create_card_object=True,
            stem=lamp_id,
        )
        if impostor_report.get("card_object") is not None:
            export_objects.append(impostor_report["card_object"])

    # 7. Render 1024x1024 Cycles GPU multi-panel studio preview
    preview_path = None
    if render_preview:
        preview_path = _render_preview_sheet(
            lod_report["LOD0"],
            out_png=PREVIEW_DIR / f"{lamp_id}_preview.png",
            samples=48,
        )

    # 8. Save intermediate working .blend in blender/work/ (git-ignored)
    blend_path = None
    if save_blend:
        blend_path = WORK_DIR / f"{lamp_id}.blend"
        blend_path.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    return {
        "id": lamp_id,
        "zone": "plaza",
        "lamp_spec": lamp_spec,
        "objects": export_objects,
        "mask_path": Path(bake_report["mask_path"]),
        "uv": uv_report,
        "polyhaven": {
            "asset_id": ph_meta["asset_id"],
            "name": ph_meta["name"],
            "url": ph_meta["url"],
            "license": "CC0",
            "from_cache": ph_meta.get("from_cache", False),
        },
        "bake": bake_report,
        "lods": {
            "triangles": lod_report["triangles"],
            "ratios_actual": lod_report["ratios_actual"],
        },
        "impostor": {
            "png": impostor_report["impostor_png"],
            "size": impostor_report["size"],
        }
        if impostor_report
        else None,
        "preview_png": str(preview_path) if preview_path else None,
        "blend_path": str(blend_path) if blend_path else None,
    }
