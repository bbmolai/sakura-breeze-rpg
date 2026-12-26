"""High-detail photorealistic PBR Notre-Dame de Paris cathedral builder for Blender 5.3.1.

Reads ``blender/data/notre_dame_layout.json`` verbatim (zero hardcoded world coordinates)
and generates 1:1 destructible objects named ``ND_<id>`` for all 252 layout entries:
- Every visual object fits strictly within <= 5% of its layout AABB (exact physics match).
- All structural masonry arrises receive 2-5 cm bevels.
- West Facade: 3 stepped recessed Gothic portals (archivolts & splayed jamb colonnettes),
  carved wimperg gables, Gallery of Kings with deeply recessed empty statue niches (ready
  for Phase 6 Scenario statues), 3D sculpted West Rose stone mullions & tracery,
  Gallery of Chimeras arcade, Twin Belfry Towers with stepped vertical buttresses,
  louvered pointed belfry lintels, bronze bourdon bells, balustrades & crocket pinnacles.
- Nave, Transepts, Apse & Exterior: clustered Gothic columns, double-tier arched flying
  buttresses with concave soffit ribs & crocket pinnacles, ribbed groin vaults, standing-seam
  lead-grey metal roofs with Gothic ridge cresting, Viollet-le-Duc central spire & cross,
  carved walnut pews, gilded bronze candelabra, high altar & grand organ.
- Materials: Poly Haven 1K CC0 PBR limestone, lead-grey zinc roof, antique bronze, walnut,
  plus realistic daytime-dark / sky-reflective / night-emissive stained glass (with packed
  emissive masks driven by Three.js time-of-day).
- Cycles OPTIX GPU multi-object UV1 bake (2048x2048): R=AO, G=Curvature/Edge-Wear,
  B=Vertical Rain Streaks + Lower Moss/Damp Water Stain.
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

from blender.lib.bake import wire_gltf_occlusion_mask
from blender.lib.coords import apply_three_transform, three_size_to_blender
from blender.lib.gpu_setup import configure_cycles_gpu
from blender.lib.polyhaven import build_polyhaven_material
from blender.lib.uv import _project_real_world_box_uv0

REPO_ROOT = Path(__file__).resolve().parents[2]
LAYOUT_PATH = REPO_ROOT / "blender" / "data" / "notre_dame_layout.json"
WORK_DIR = REPO_ROOT / "blender" / "work"
BAKE_DIR = WORK_DIR / "bakes"
PREVIEW_DIR = WORK_DIR / "previews"
TEX_CACHE_DIR = WORK_DIR / "cathedral_textures"

# Material slot indices shared cleanly across Notre-Dame cathedral meshes
MAT_LIMESTONE = 0
MAT_LEAD_ROOF = 1
MAT_BRONZE = 2
MAT_WALNUT = 3
MAT_DARK_LOUVER = 4
MAT_GLASS_WEST = 5
MAT_GLASS_NORTH = 6
MAT_GLASS_SOUTH = 7
MAT_GLASS_LANCET = 8


# =============================================================================
# 1. LOW-LEVEL BMESH PRIMITIVE & GOTHIC GEOMETRY HELPERS
# =============================================================================


def _add_box(
    bm: bmesh.types.BMesh,
    cx: float,
    cy: float,
    cz: float,
    sx: float,
    sy: float,
    sz: float,
    mat_idx: int = 0,
    bevel: float = 0.0,
    bevel_segs: int = 1,
    rot_mat: Matrix | None = None,
) -> list[bmesh.types.BMVert]:
    """Create an axis-aligned (or rotated) box with optional 2-5 cm chamfer bevel."""
    sx = max(float(sx), 0.01)
    sy = max(float(sy), 0.01)
    sz = max(float(sz), 0.01)

    tmp = bmesh.new()
    bmesh.ops.create_cube(tmp, size=1.0)
    bmesh.ops.scale(tmp, vec=(sx, sy, sz), verts=tmp.verts)

    if bevel > 0.002:
        max_b = min(sx, sy, sz) * 0.28
        b_amt = min(float(bevel), max_b)
        if b_amt > 0.002:
            bmesh.ops.bevel(
                tmp,
                geom=list(tmp.edges),
                offset=b_amt,
                offset_type="OFFSET",
                segments=max(1, int(bevel_segs)),
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )

    if rot_mat is not None:
        bmesh.ops.transform(tmp, matrix=rot_mat, verts=tmp.verts)
    bmesh.ops.translate(tmp, vec=(cx, cy, cz), verts=tmp.verts)

    vert_map = {}
    new_verts = []
    for v in tmp.verts:
        nv = bm.verts.new(v.co)
        vert_map[v.index] = nv
        new_verts.append(nv)
    tmp.verts.index_update()
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vert_map[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = False
        except ValueError:
            pass
    tmp.free()
    return new_verts


def _add_cylinder(
    bm: bmesh.types.BMesh,
    cx: float,
    cy: float,
    cz: float,
    r_bot: float,
    r_top: float,
    height: float,
    segs: int = 12,
    mat_idx: int = 0,
    smooth: bool = True,
    rot_mat: Matrix | None = None,
    cap_ends: bool = True,
) -> None:
    r_bot = max(float(r_bot), 0.005)
    r_top = max(float(r_top), 0.005)
    height = max(float(height), 0.01)

    tmp = bmesh.new()
    bmesh.ops.create_cone(
        tmp,
        cap_ends=cap_ends,
        cap_tris=False,
        segments=max(4, int(segs)),
        radius1=r_bot,
        radius2=r_top,
        depth=height,
    )
    if rot_mat is not None:
        bmesh.ops.transform(tmp, matrix=rot_mat, verts=tmp.verts)
    bmesh.ops.translate(tmp, vec=(cx, cy, cz), verts=tmp.verts)

    tmp.verts.index_update()
    vert_map = {v.index: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vert_map[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = smooth
        except ValueError:
            pass
    tmp.free()


def _add_extruded_polygon_xz(
    bm: bmesh.types.BMesh,
    pts_xz: list[tuple[float, float]],
    y0: float,
    y1: float,
    mat_idx: int = 0,
    bevel: float = 0.0,
) -> None:
    """Extrude a 2D counter-clockwise polygon in the local XZ plane along Y from y0 to y1."""
    if len(pts_xz) < 3 or abs(y1 - y0) < 1e-4:
        return
    ya, yb = (y0, y1) if y0 < y1 else (y1, y0)
    tmp = bmesh.new()
    front = [tmp.verts.new((float(x), ya, float(z))) for x, z in pts_xz]
    back = [tmp.verts.new((float(x), yb, float(z))) for x, z in pts_xz]
    n = len(pts_xz)
    try:
        tmp.faces.new(front)
    except ValueError:
        pass
    try:
        tmp.faces.new(list(reversed(back)))
    except ValueError:
        pass
    for i in range(n):
        j = (i + 1) % n
        try:
            tmp.faces.new([front[i], back[i], back[j], front[j]])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    if bevel > 0.002:
        bmesh.ops.bevel(
            tmp,
            geom=list(tmp.edges),
            offset=min(bevel, abs(yb - ya) * 0.24),
            offset_type="OFFSET",
            segments=1,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    tmp.verts.index_update()
    vmap = {v.index: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vmap[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = False
        except ValueError:
            pass
    tmp.free()


def _add_extruded_polygon_yz(
    bm: bmesh.types.BMesh,
    pts_yz: list[tuple[float, float]],
    x0: float,
    x1: float,
    mat_idx: int = 0,
    bevel: float = 0.0,
) -> None:
    """Extrude a 2D polygon in the local YZ plane along X from x0 to x1."""
    if len(pts_yz) < 3 or abs(x1 - x0) < 1e-4:
        return
    xa, xb = (x0, x1) if x0 < x1 else (x1, x0)
    tmp = bmesh.new()
    left = [tmp.verts.new((xa, float(y), float(z))) for y, z in pts_yz]
    right = [tmp.verts.new((xb, float(y), float(z))) for y, z in pts_yz]
    n = len(pts_yz)
    try:
        tmp.faces.new(list(reversed(left)))
    except ValueError:
        pass
    try:
        tmp.faces.new(right)
    except ValueError:
        pass
    for i in range(n):
        j = (i + 1) % n
        try:
            tmp.faces.new([left[i], left[j], right[j], right[i]])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    if bevel > 0.002:
        bmesh.ops.bevel(
            tmp,
            geom=list(tmp.edges),
            offset=min(bevel, abs(xb - xa) * 0.24),
            offset_type="OFFSET",
            segments=1,
            profile=0.5,
            affect="EDGES",
            clamp_overlap=True,
        )
    tmp.verts.index_update()
    vmap = {v.index: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vmap[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = False
        except ValueError:
            pass
    tmp.free()


def _add_ring_extruded_xz(
    bm: bmesh.types.BMesh,
    cx: float,
    cz: float,
    r_inner: float,
    r_outer: float,
    y0: float,
    y1: float,
    segs: int = 36,
    mat_idx: int = 0,
    start_ang: float = 0.0,
    end_ang: float = math.tau,
) -> None:
    """Create a thick circular stone ring (or partial arch ring) in local XZ extruded along Y."""
    ya, yb = (y0, y1) if y0 < y1 else (y1, y0)
    full = abs((end_ang - start_ang) - math.tau) < 1e-4
    steps = max(6, int(segs))
    n_pts = steps if full else steps + 1

    tmp = bmesh.new()
    in_f, out_f, in_b, out_b = [], [], [], []
    for i in range(n_pts):
        t = i / steps
        a = start_ang + (end_ang - start_ang) * t
        ca, sa = math.cos(a), math.sin(a)
        in_f.append(tmp.verts.new((cx + ca * r_inner, ya, cz + sa * r_inner)))
        out_f.append(tmp.verts.new((cx + ca * r_outer, ya, cz + sa * r_outer)))
        in_b.append(tmp.verts.new((cx + ca * r_inner, yb, cz + sa * r_inner)))
        out_b.append(tmp.verts.new((cx + ca * r_outer, yb, cz + sa * r_outer)))

    seg_count = steps
    for i in range(seg_count):
        j = (i + 1) % n_pts if full else i + 1
        quads = [
            [in_f[i], out_f[i], out_f[j], in_f[j]],
            [out_b[i], in_b[i], in_b[j], out_b[j]],
            [out_f[i], out_b[i], out_b[j], out_f[j]],
            [in_b[i], in_f[i], in_f[j], in_b[j]],
        ]
        for q in quads:
            try:
                tmp.faces.new(q)
            except ValueError:
                pass
    if not full:
        try:
            tmp.faces.new([in_f[0], in_b[0], out_b[0], out_f[0]])
            tmp.faces.new([out_f[-1], out_b[-1], in_b[-1], in_f[-1]])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    tmp.verts.index_update()
    vmap = {v.index: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vmap[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = False
        except ValueError:
            pass
    tmp.free()


def _add_pointed_arch_band_xz(
    bm: bmesh.types.BMesh,
    cx: float,
    z_spring: float,
    half_inner: float,
    half_outer: float,
    arch_rise: float,
    y0: float,
    y1: float,
    mat_idx: int = 0,
    segs_half: int = 8,
    z_base: float | None = None,
) -> None:
    """Create a Gothic pointed arch band (archivolt) in local XZ extruded along Y."""
    ya, yb = (y0, y1) if y0 < y1 else (y1, y0)
    # Build points along left-up-to-apex-down-to-right for inner & outer curves
    def _arch_curve(hw: float, rise: float) -> list[tuple[float, float]]:
        pts = []
        if z_base is not None and z_base < z_spring - 0.01:
            pts.append((cx - hw, z_base))
        for i in range(segs_half + 1):
            t = i / segs_half
            # Quadratic Gothic ogive left side: (-hw, 0) -> (-hw*0.86, rise*0.62) -> (0, rise)
            x = (1 - t) ** 2 * (-hw) + 2 * (1 - t) * t * (-hw * 0.84) + t * t * 0.0
            z = (1 - t) ** 2 * 0.0 + 2 * (1 - t) * t * (rise * 0.64) + t * t * rise
            pts.append((cx + x, z_spring + z))
        for i in range(1, segs_half + 1):
            t = i / segs_half
            x = (1 - t) ** 2 * 0.0 + 2 * (1 - t) * t * (hw * 0.84) + t * t * hw
            z = (1 - t) ** 2 * rise + 2 * (1 - t) * t * (rise * 0.64) + t * t * 0.0
            pts.append((cx + x, z_spring + z))
        if z_base is not None and z_base < z_spring - 0.01:
            pts.append((cx + hw, z_base))
        return pts

    inner = _arch_curve(half_inner, arch_rise)
    outer = _arch_curve(half_outer, arch_rise + (half_outer - half_inner) * 0.92)
    n = min(len(inner), len(outer))

    tmp = bmesh.new()
    vf_in = [tmp.verts.new((x, ya, z)) for x, z in inner[:n]]
    vf_out = [tmp.verts.new((x, ya, z)) for x, z in outer[:n]]
    vb_in = [tmp.verts.new((x, yb, z)) for x, z in inner[:n]]
    vb_out = [tmp.verts.new((x, yb, z)) for x, z in outer[:n]]

    for i in range(n - 1):
        quads = [
            [vf_in[i], vf_out[i], vf_out[i + 1], vf_in[i + 1]],
            [vb_out[i], vb_in[i], vb_in[i + 1], vb_out[i + 1]],
            [vf_out[i], vb_out[i], vb_out[i + 1], vf_out[i + 1]],
            [vb_in[i], vf_in[i], vf_in[i + 1], vb_in[i + 1]],
        ]
        for q in quads:
            try:
                tmp.faces.new(q)
            except ValueError:
                pass
    try:
        tmp.faces.new([vf_in[0], vb_in[0], vb_out[0], vf_out[0]])
        tmp.faces.new([vf_out[-1], vb_out[-1], vb_in[-1], vf_in[-1]])
    except ValueError:
        pass

    bmesh.ops.recalc_face_normals(tmp, faces=list(tmp.faces))
    tmp.verts.index_update()
    vmap = {v.index: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vmap[v.index] for v in f.verts])
            nf.material_index = mat_idx
            nf.smooth = False
        except ValueError:
            pass
    tmp.free()


def _clamp_bmesh_to_aabb(bm: bmesh.types.BMesh, bx: float, by: float, bz: float, margin_ratio: float = 1.045) -> None:
    """Enforce hard contract: every vertex stays strictly inside <= 5% of original half-extents."""
    lx = bx * margin_ratio
    ly = by * margin_ratio
    lz = bz * margin_ratio
    for v in bm.verts:
        if v.co.x > lx:
            v.co.x = lx
        elif v.co.x < -lx:
            v.co.x = -lx
        if v.co.y > ly:
            v.co.y = ly
        elif v.co.y < -ly:
            v.co.y = -ly
        if v.co.z > lz:
            v.co.z = lz
        elif v.co.z < -lz:
            v.co.z = -lz


# =============================================================================
# 2. SPECIALIZED GOTHIC ARCHITECTURAL PIECE BUILDERS (ALL 252 LAYOUT IDs)
#    Coordinate convention in Blender local space (derived via coords.py):
#      Three.js +X -> Blender +X  (width  = 2*bx)
#      Three.js +Z -> Blender -Y  (front of West Facade faces Blender -Y!)
#      Three.js +Y -> Blender +Z  (height = 2*bz)
# =============================================================================


def _build_west_pier(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Monumental West Facade buttress pier: chamfered ashlar core, projecting front buttress
    pilaster with weathered dripstone setbacks, and on ground tier (_t0) stepped Gothic portal jambs.
    """
    is_ground = pid.endswith("_t0")
    is_outer = pid.startswith(("west_pier_0_", "west_pier_3_"))
    pier_idx = int(pid.split("_")[2])

    # Main chamfered ashlar pier core
    _add_box(bm, 0.0, 0.04 * by, 0.0, bx * 1.94, by * 1.84, bz * 1.98, MAT_LIMESTONE, bevel=0.045)

    # Projecting vertical Gothic buttress rib on West Facade (-Y face)
    rib_w = bx * 0.96
    rib_d = by * 0.34
    _add_box(bm, 0.0, -by + rib_d * 0.5, 0.0, rib_w, rib_d, bz * 1.98, MAT_LIMESTONE, bevel=0.035)

    # Secondary flanking vertical pilasters framing the central buttress rib
    for sx in (-1.0, 1.0):
        _add_box(bm, sx * bx * 0.68, -by * 0.80, 0.0, bx * 0.36, by * 0.36, bz * 1.96, MAT_LIMESTONE, bevel=0.028)

    # Horizontal weathered stringcourse / dripstone molding (larmier) at top & mid-height
    _add_box(bm, 0.0, -0.02 * by, bz - 0.14, bx * 2.04, by * 2.04, 0.26, MAT_LIMESTONE, bevel=0.035)
    if is_ground:
        # Ground plinth stepped base (weathered damp zone)
        _add_box(bm, 0.0, 0.0, -bz + 0.36, bx * 2.06, by * 2.06, 0.72, MAT_LIMESTONE, bevel=0.04)
        _add_box(bm, 0.0, 0.0, -bz + 0.84, bx * 2.01, by * 2.01, 0.24, MAT_LIMESTONE, bevel=0.03)
        # 3-step recessed splayed Gothic portal jamb colonnettes along inner portal flanks
        flank_dirs = [1.0] if pier_idx == 0 else ([-1.0] if pier_idx == 3 else [-1.0, 1.0])
        for fx in flank_dirs:
            for step_i in range(3):
                col_x = fx * (bx * 0.96 - step_i * 0.08)
                col_y = -by * 0.88 + step_i * (by * 0.34)
                _add_cylinder(bm, col_x, col_y, 0.05 * bz, 0.085, 0.078, bz * 1.78, segs=10, mat_idx=MAT_LIMESTONE)
                # Capital & base collar on each jamb shaft
                _add_box(bm, col_x, col_y, bz - 0.34, 0.22, 0.22, 0.24, MAT_LIMESTONE, bevel=0.02)
                _add_box(bm, col_x, col_y, -bz + 0.82, 0.22, 0.22, 0.26, MAT_LIMESTONE, bevel=0.02)
    else:
        # Upper tier blind Gothic niche panel on outer face of buttress
        if not is_outer or pid.endswith("_t2"):
            _add_box(bm, 0.0, -by * 0.92, 0.0, bx * 0.56, by * 0.14, bz * 1.25, MAT_LIMESTONE, bevel=0.025)
        # Sloped setback cornice at base of tier
        _add_box(bm, 0.0, -0.02 * by, -bz + 0.14, bx * 2.02, by * 2.02, 0.24, MAT_LIMESTONE, bevel=0.035)


def _build_west_portal_arch(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Three stepped concentric recessed Gothic pointed archivolts + carved tympanum & spandrel wall.
    Faces West Plaza (-Y in Blender local space) while staying strictly inside the arch AABB.
    """
    # Rear backing structural lintel wall (recessed behind +Y so front archivolts have deep shadow!)
    _add_box(bm, 0.0, by * 0.48, bz * 0.22, bx * 1.98, by * 0.94, bz * 1.52, MAT_LIMESTONE, bevel=0.03)
    # Upper spandrel wall across full depth above the pointed arch apex
    _add_box(bm, 0.0, 0.0, bz * 0.68, bx * 2.00, by * 1.96, bz * 0.64, MAT_LIMESTONE, bevel=0.035)

    # 3 stepped concentric Gothic pointed archivolts stepping inward from -by -> +by*0.15!
    arch_rise = bz * 1.48
    z_spring = -bz * 0.96
    for order in range(3):
        frac = order / 3.0
        y_front = -by * (0.98 - order * 0.34)
        y_back = y_front + by * 0.38
        hw_out = bx * (0.98 - order * 0.085)
        hw_in = hw_out - bx * 0.115
        _add_pointed_arch_band_xz(
            bm,
            cx=0.0,
            z_spring=z_spring,
            half_inner=hw_in,
            half_outer=hw_out,
            arch_rise=arch_rise - order * 0.14,
            y0=y_front,
            y1=y_back,
            mat_idx=MAT_LIMESTONE,
            segs_half=9,
        )
        # Flanking spandrel corner fillers beside each archivolt order
        for sx in (-1.0, 1.0):
            sp_w = max(0.18, bx - hw_out + 0.16)
            _add_box(
                bm,
                sx * (bx - sp_w * 0.5),
                0.5 * (y_front + y_back),
                bz * 0.32,
                sp_w,
                y_back - y_front,
                bz * 1.25,
                MAT_LIMESTONE,
                bevel=0.025,
            )

    # Carved Gothic Tympanum horizontal lintel frieze & recessed relief niches inside innermost arch
    tymp_w = bx * 1.32
    _add_box(bm, 0.0, 0.06 * by, -bz * 0.64, tymp_w, by * 0.36, bz * 0.36, MAT_LIMESTONE, bevel=0.025)
    _add_box(bm, 0.0, 0.12 * by, -bz * 0.12, tymp_w * 0.72, by * 0.28, bz * 0.58, MAT_LIMESTONE, bevel=0.025)

    # Projecting weathered cornice cap along top edge
    _add_box(bm, 0.0, -0.04 * by, bz - 0.10, bx * 2.02, by * 2.04, 0.20, MAT_LIMESTONE, bevel=0.03)


def _build_west_portal_gable(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Carved Gothic triangular wimperg portal gable with recessed trefoil, crocket bevels & gilded finial."""
    # Main triangular outer gable slab
    outer_tri = [(-bx * 0.98, -bz * 0.96), (bx * 0.98, -bz * 0.96), (0.0, bz * 0.90)]
    _add_extruded_polygon_xz(bm, outer_tri, -by * 0.65, by * 0.85, MAT_LIMESTONE, bevel=0.03)

    # Raised beveled raking coping ribs along left & right gable slopes + carved stone crockets
    for sx in (-1.0, 1.0):
        dx = -sx * bx * 0.94
        dz = bz * 1.82
        length = math.hypot(dx, dz)
        # In Blender right-handed coords, Rotation(-ang, Y) maps +X -> (+cos, 0, +sin)
        ang = math.atan2(dz, dx)
        rmat = Matrix.Rotation(-ang, 4, "Y")
        _add_box(
            bm,
            sx * bx * 0.47,
            -by * 0.55,
            -bz * 0.04,
            length,
            by * 0.62,
            0.22,
            MAT_LIMESTONE,
            bevel=0.025,
            rot_mat=rmat,
        )
        # 4 sculpted Gothic crocket buds stepping up each gable edge
        for ci in range(4):
            t = 0.22 + ci * 0.20
            cx = sx * bx * 0.94 * (1.0 - t)
            cz = -bz * 0.90 + bz * 1.78 * t + 0.10
            _add_box(bm, cx, -by * 0.55, cz, 0.15, 0.17, 0.15, MAT_LIMESTONE, bevel=0.025)

    # Recessed Gothic blind trilobe/rosette relief in center of gable
    _add_ring_extruded_xz(
        bm, 0.0, -bz * 0.22, bz * 0.22, bz * 0.36, -by * 0.92, -by * 0.45, segs=18, mat_idx=MAT_LIMESTONE
    )
    # Gilded apex fleuron finial crowning the gable
    _add_cylinder(bm, 0.0, -by * 0.35, bz * 0.86, 0.14, 0.02, bz * 0.28, segs=6, mat_idx=MAT_BRONZE)


def _build_west_gallery(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Gallery of Kings (Galerie des Rois): deeply recessed pointed Gothic statue niches
    with slender divider colonnettes, pedestals & pierced parapet — niches intentionally left
    empty for Phase 6 Scenario statues!
    """
    is_center = pid.endswith("_C")
    n_niches = 9 if is_center else 7
    niche_pitch = (bx * 1.92) / n_niches

    # Solid rear backing masonry behind the recessed statue niches (+Y side)
    _add_box(bm, 0.0, by * 0.26, 0.0, bx * 2.00, by * 1.44, bz * 1.96, MAT_LIMESTONE, bevel=0.035)

    # Continuous projecting lower sill / statue pedestal bench along -Y front
    _add_box(bm, 0.0, -by * 0.35, -bz + 0.24, bx * 2.02, by * 1.32, 0.48, MAT_LIMESTONE, bevel=0.035)
    # Continuous projecting upper Gothic cornice + blind balustrade frieze
    _add_box(bm, 0.0, -by * 0.32, bz - 0.20, bx * 2.02, by * 1.36, 0.38, MAT_LIMESTONE, bevel=0.035)
    _add_box(bm, 0.0, -by * 0.72, bz - 0.48, bx * 2.00, by * 0.56, 0.22, MAT_LIMESTONE, bevel=0.025)

    # Carved Gothic piers, colonnettes, pedestals & pointed trefoil canopies framing each EMPTY niche
    niche_h = bz * 1.36
    niche_z_bot = -bz + 0.48
    niche_z_spring = niche_z_bot + niche_h * 0.68
    niche_y_front = -by * 0.96
    niche_y_back = -by * 0.44

    for i in range(n_niches + 1):
        px = -bx * 0.96 + i * niche_pitch
        # Dividing Gothic buttress pier + engaged slender colonnette
        _add_box(bm, px, 0.5 * (niche_y_front + niche_y_back), -0.04, 0.14, by * 0.54, niche_h, MAT_LIMESTONE, bevel=0.02)
        _add_cylinder(bm, px, niche_y_front + 0.04, -0.04, 0.055, 0.052, niche_h * 0.92, segs=8, mat_idx=MAT_LIMESTONE)

    for i in range(n_niches):
        cx = -bx * 0.96 + (i + 0.5) * niche_pitch
        hw = niche_pitch * 0.42
        # Individual octagonal statue pedestal corbel inside empty niche
        _add_cylinder(bm, cx, niche_y_front + 0.22, niche_z_bot + 0.10, 0.14, 0.17, 0.20, segs=8, mat_idx=MAT_LIMESTONE)
        # Pointed Gothic canopy arch crowning the niche
        _add_pointed_arch_band_xz(
            bm,
            cx=cx,
            z_spring=niche_z_spring,
            half_inner=hw * 0.72,
            half_outer=hw * 1.06,
            arch_rise=niche_h * 0.30,
            y0=niche_y_front,
            y1=niche_y_back,
            mat_idx=MAT_LIMESTONE,
            segs_half=5,
        )


def _build_west_wall(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Upper West Facade wall bays framing the Great West Rose (C) and twin side lancet windows (L/R)."""
    is_center = pid.endswith("_C")
    if is_center:
        # Wall bay spans y=12.88..24.32 (center 18.6); rose center is at world y=16.5 -> local z = -2.10!
        rose_cz = -2.10
        rose_r = 3.92
        # Build clean solid masonry around the circular cutout via 36 radial wedges to the rectangle bounds
        segs = 36
        for i in range(segs):
            a0 = (i / segs) * math.tau
            a1 = ((i + 1) / segs) * math.tau
            amid = 0.5 * (a0 + a1)
            p0_in = (math.cos(a0) * rose_r, rose_cz + math.sin(a0) * rose_r)
            p1_in = (math.cos(a1) * rose_r, rose_cz + math.sin(a1) * rose_r)

            def _ray_to_rect(ang: float) -> tuple[float, float]:
                ca, sa = math.cos(ang), math.sin(ang)
                ts = []
                if ca > 1e-5:
                    ts.append(bx / ca)
                elif ca < -1e-5:
                    ts.append(-bx / ca)
                if sa > 1e-5:
                    ts.append((bz - rose_cz) / sa)
                elif sa < -1e-5:
                    ts.append((-bz - rose_cz) / sa)
                t = min(v for v in ts if v > 0)
                return (ca * t, rose_cz + sa * t)

            p0_out = _ray_to_rect(a0)
            p1_out = _ray_to_rect(a1)
            quad = [p0_in, p0_out, p1_out, p1_in]
            _add_extruded_polygon_xz(bm, quad, -by * 0.90, by * 0.92, MAT_LIMESTONE, bevel=0.0)

        # Beveled outer recessed Gothic stone molding ring framing the rose aperture on -Y face
        _add_ring_extruded_xz(
            bm, 0.0, rose_cz, rose_r - 0.04, rose_r + 0.34, -by * 1.02, -by * 0.50, segs=36, mat_idx=MAT_LIMESTONE
        )
        # Upper blind arcade cornice above the rose window
        _add_box(bm, 0.0, -by * 0.15, bz - 0.32, bx * 2.00, by * 1.85, 0.56, MAT_LIMESTONE, bevel=0.03)
    else:
        # Side West Facade wall bays framing tall side lancet windows (world y=13.3..19.5 -> local z=-5.3..+0.9)
        win_hw = 1.76
        win_z0 = -5.25
        win_z1 = 0.88
        # Left, right, top & bottom stone framing masonry around window cutout
        side_w = max(0.35, bx - win_hw)
        for sx in (-1.0, 1.0):
            _add_box(bm, sx * (win_hw + side_w * 0.5), 0.0, 0.0, side_w, by * 1.92, bz * 1.98, MAT_LIMESTONE, bevel=0.035)
        top_h = max(0.4, bz - win_z1)
        _add_box(bm, 0.0, 0.0, win_z1 + top_h * 0.5, win_hw * 2.04, by * 1.92, top_h, MAT_LIMESTONE, bevel=0.035)
        bot_h = max(0.3, win_z0 - (-bz))
        _add_box(bm, 0.0, 0.0, -bz + bot_h * 0.5, win_hw * 2.04, by * 1.92, bot_h, MAT_LIMESTONE, bevel=0.035)

        # Sculpted Gothic central stone mullion & twin inner pointed lancet arches + upper oculus!
        _add_box(bm, 0.0, -by * 0.25, 0.5 * (win_z0 + win_z1) - 0.55, 0.22, by * 1.25, (win_z1 - win_z0) * 0.78, MAT_LIMESTONE, bevel=0.025)
        for sx in (-0.88, 0.88):
            _add_pointed_arch_band_xz(
                bm, sx, win_z1 - 2.1, 0.66, 0.86, 1.05, -by * 0.96, by * 0.40, MAT_LIMESTONE, segs_half=6
            )
        _add_ring_extruded_xz(
            bm, 0.0, win_z1 - 0.65, 0.42, 0.64, -by * 0.96, by * 0.45, segs=20, mat_idx=MAT_LIMESTONE
        )
        # Outer stepped pointed window hood archivolt
        _add_pointed_arch_band_xz(
            bm, 0.0, win_z1 - 1.5, win_hw - 0.05, win_hw + 0.36, 1.85, -by * 1.02, -by * 0.35, MAT_LIMESTONE, segs_half=8
        )


def _build_rose_frame(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Sculpted 3D Gothic Rose Window stone tracery: thick molded stone ring, 12 radial
    colonnette mullions, 12 inner pointed lancet petals, 12 outer rosette oculi & central hub.
    Note: transept_rose_* already carries a +/-90deg yaw quaternion on the object itself, so
    ALL rose frames are authored in local XZ (thickness along local Y) with zero double-rotation!
    """
    rad = min(max(bx, by), bz) * 0.985
    thick = min(bx, by)

    tmp = bmesh.new()
    # 1. Heavy molded outer stone ring (stepped bevel profile)
    _add_ring_extruded_xz(tmp, 0.0, 0.0, rad * 0.89, rad * 1.00, -thick * 0.95, thick * 0.95, segs=36, mat_idx=MAT_LIMESTONE)
    _add_ring_extruded_xz(tmp, 0.0, 0.0, rad * 0.85, rad * 0.92, -thick * 0.68, thick * 0.68, segs=36, mat_idx=MAT_LIMESTONE)

    # 2. Mid structural stone ring & central carved oculus hub
    _add_ring_extruded_xz(tmp, 0.0, 0.0, rad * 0.52, rad * 0.59, -thick * 0.72, thick * 0.72, segs=24, mat_idx=MAT_LIMESTONE)
    _add_ring_extruded_xz(tmp, 0.0, 0.0, rad * 0.14, rad * 0.22, -thick * 0.78, thick * 0.78, segs=18, mat_idx=MAT_LIMESTONE)
    _add_cylinder(
        tmp, 0.0, 0.0, 0.0, rad * 0.14, rad * 0.14, thick * 1.15, segs=12, mat_idx=MAT_LIMESTONE,
        rot_mat=Matrix.Rotation(math.pi * 0.5, 4, "X")
    )

    # 3. 12 Primary radial carved stone colonnettes + 12 outer rosette medallions + 24 secondary mullions
    for i in range(12):
        a = (i / 12.0) * math.tau
        rmat = Matrix.Rotation(-a, 4, "Y")
        r_mid = rad * 0.54
        spoke_len = rad * 0.74
        _add_box(
            tmp,
            math.cos(a) * r_mid,
            0.0,
            math.sin(a) * r_mid,
            spoke_len,
            thick * 1.25,
            0.14,
            MAT_LIMESTONE,
            bevel=0.02,
            rot_mat=rmat,
        )
        a_mid = a + math.tau / 24.0
        oc_r = rad * 0.735
        _add_ring_extruded_xz(
            tmp,
            math.cos(a_mid) * oc_r,
            math.sin(a_mid) * oc_r,
            rad * 0.082,
            rad * 0.128,
            -thick * 0.60,
            thick * 0.60,
            segs=12,
            mat_idx=MAT_LIMESTONE,
        )
        r_in = rad * 0.37
        rmat_m = Matrix.Rotation(-a_mid, 4, "Y")
        _add_box(
            tmp,
            math.cos(a_mid) * r_in,
            0.0,
            math.sin(a_mid) * r_in,
            rad * 0.32,
            thick * 0.92,
            0.09,
            MAT_LIMESTONE,
            bevel=0.015,
            rot_mat=rmat_m,
        )

    tmp.verts.index_update()
    vmap = {v.index: bm.verts.new(v.co) for v in tmp.verts}
    for f in tmp.faces:
        try:
            nf = bm.faces.new([vmap[v.index] for v in f.verts])
            nf.material_index = f.material_index
            nf.smooth = False
        except ValueError:
            pass
    tmp.free()


def _build_stained_glass(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Realistic Cathedral stained glass pane (circular in local XZ for all rose windows,
    since transept_rose_* object quaternion already rotates local XZ -> world YZ!).
    """
    if "rose_north" in pid:
        mat_idx = MAT_GLASS_NORTH
    elif "rose_south" in pid:
        mat_idx = MAT_GLASS_SOUTH
    elif "west_rose" in pid:
        mat_idx = MAT_GLASS_WEST
    else:
        mat_idx = MAT_GLASS_LANCET

    if "rose" in pid:
        rad = min(max(bx, by), bz) * 0.99
        thick = max(0.08, min(bx, by) * 0.55)
        rmat = Matrix.Rotation(math.pi * 0.5, 4, "X")
        _add_cylinder(bm, 0.0, 0.0, 0.0, rad, rad, thick, segs=32, mat_idx=mat_idx, smooth=False, rot_mat=rmat)
    else:
        _add_box(bm, 0.0, 0.0, 0.0, bx * 1.96, by * 1.15, bz * 1.96, mat_idx, bevel=0.015)


def _build_west_chimera(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Grande Galerie (Gallery of Chimeras): open slender Gothic colonnade arcade, upper cornice & balustrade."""
    # Rear arcade backing wall
    _add_box(bm, 0.0, by * 0.56, 0.0, bx * 2.00, by * 0.84, bz * 1.96, MAT_LIMESTONE, bevel=0.03)
    # Lower gallery walkway slab & projecting bold upper cornice
    _add_box(bm, 0.0, -by * 0.10, -bz + 0.22, bx * 2.02, by * 1.84, 0.44, MAT_LIMESTONE, bevel=0.035)
    _add_box(bm, 0.0, -by * 0.12, bz - 0.24, bx * 2.04, by * 1.90, 0.46, MAT_LIMESTONE, bevel=0.035)

    # 6 slender open pointed Gothic arches along the -Y facade
    n_bays = 7 if pid.endswith("_1") else 6
    pitch = (bx * 1.92) / n_bays
    arch_z_bot = -bz + 0.44
    arch_h = bz * 1.32
    y_f = -by * 0.94
    y_b = -by * 0.52

    for i in range(n_bays + 1):
        px = -bx * 0.96 + i * pitch
        _add_cylinder(bm, px, 0.5 * (y_f + y_b), arch_z_bot + arch_h * 0.45, 0.085, 0.078, arch_h * 0.90, segs=8, mat_idx=MAT_LIMESTONE)
    for i in range(n_bays):
        cx = -bx * 0.96 + (i + 0.5) * pitch
        hw = pitch * 0.44
        _add_pointed_arch_band_xz(
            bm, cx, arch_z_bot + arch_h * 0.58, hw * 0.74, hw * 1.04, arch_h * 0.42, y_f, y_b, MAT_LIMESTONE, segs_half=5
        )


def _build_tower_pier(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Twin Belfry Tower stepped vertical corner buttress pier with chamfered pilasters & belfry jambs."""
    # Main heavy chamfered tower corner shaft
    _add_box(bm, 0.0, 0.0, 0.0, bx * 1.88, by * 1.88, bz * 1.98, MAT_LIMESTONE, bevel=0.045)
    # Stepped vertical Gothic buttress fins on outer X & Y corners
    _add_box(bm, 0.0, 0.0, -bz * 0.22, bx * 2.02, by * 1.32, bz * 1.54, MAT_LIMESTONE, bevel=0.035)
    _add_box(bm, 0.0, 0.0, -bz * 0.22, bx * 1.32, by * 2.02, bz * 1.54, MAT_LIMESTONE, bevel=0.035)
    # Sloped dripstone weathering bands at mid-height & top
    for z_band in (-bz + 0.16, 0.0, bz - 0.18):
        _add_box(bm, 0.0, 0.0, z_band, bx * 2.05, by * 2.05, 0.26, MAT_LIMESTONE, bevel=0.035)
    # Engaged Gothic corner shafts
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            _add_cylinder(bm, sx * bx * 0.86, sy * by * 0.86, 0.0, 0.10, 0.095, bz * 1.92, segs=8, mat_idx=MAT_LIMESTONE)


def _build_tower_beam(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Twin Belfry Tower upper arch lintel beam: twin pointed Gothic belfry arches with dark louvers & cornice."""
    # Top structural frieze & bold cornice cap
    _add_box(bm, 0.0, 0.0, bz * 0.56, bx * 2.00, by * 1.98, bz * 0.86, MAT_LIMESTONE, bevel=0.035)
    # Central stone trumeau mullion dividing the twin belfry openings
    _add_box(bm, 0.0, 0.0, -bz * 0.35, 0.44, by * 1.72, bz * 1.25, MAT_LIMESTONE, bevel=0.03)
    # Flanking jamb stubs
    for sx in (-1.0, 1.0):
        _add_box(bm, sx * (bx - 0.30), 0.0, -bz * 0.35, 0.58, by * 1.78, bz * 1.25, MAT_LIMESTONE, bevel=0.03)
    # Twin pointed Gothic belfry arch heads + dark angled acoustic louver slats
    for sx in (-bx * 0.46, bx * 0.46):
        hw = bx * 0.38
        _add_pointed_arch_band_xz(
            bm, sx, -bz * 0.95, hw * 0.78, hw * 1.08, bz * 1.22, -by * 0.94, by * 0.94, MAT_LIMESTONE, segs_half=6
        )
        # 3 angled dark slate/oak acoustic louver slats tucked cleanly inside each belfry arch head
        rmat = Matrix.Rotation(0.55, 4, "X")
        for li in range(3):
            lz = -bz * 0.72 + li * (bz * 0.34)
            lw = hw * (1.46 - li * 0.22)
            _add_box(bm, sx, 0.0, lz, lw, by * 0.85, 0.08, MAT_DARK_LOUVER, bevel=0.01, rot_mat=rmat)


def _build_tower_crown(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Tower roof deck slab + bold corbelled cornice + carved Gothic pierced stone parapet railing."""
    # Main tower roof slab (lower half)
    _add_box(bm, 0.0, 0.0, -bz * 0.46, bx * 2.02, by * 2.02, bz * 1.04, MAT_LIMESTONE, bevel=0.04)
    # Perimeter carved Gothic parapet railing (upper half)
    rail_z = bz * 0.48
    rail_h = bz * 0.92
    coping_z = bz - 0.09
    for sy in (-1.0, 1.0):
        _add_box(bm, 0.0, sy * (by - 0.18), coping_z, bx * 2.02, 0.34, 0.18, MAT_LIMESTONE, bevel=0.025)
        for i in range(9):
            px = -bx * 0.92 + (i / 8.0) * (bx * 1.84)
            _add_box(bm, px, sy * (by - 0.18), rail_z, 0.16, 0.22, rail_h, MAT_LIMESTONE, bevel=0.02)
    for sx in (-1.0, 1.0):
        _add_box(bm, sx * (bx - 0.18), 0.0, coping_z, 0.34, by * 2.02, 0.18, MAT_LIMESTONE, bevel=0.025)
        for i in range(7):
            py = -by * 0.88 + (i / 6.0) * (by * 1.76)
            _add_box(bm, sx * (bx - 0.18), py, rail_z, 0.22, 0.16, rail_h, MAT_LIMESTONE, bevel=0.02)


def _build_tower_bell(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Monumental lathed historic bronze cathedral bourdon bell ('Emmanuel') with oak yoke & clapper."""
    rad = min(bx, by) * 0.92
    # Multi-ring flared bronze bell profile from sound bow up to shoulder & canons
    profile = [
        (-bz * 0.82, rad * 0.98),
        (-bz * 0.68, rad * 0.88),
        (-bz * 0.40, rad * 0.64),
        (bz * 0.05, rad * 0.50),
        (bz * 0.40, rad * 0.44),
        (bz * 0.56, rad * 0.32),
        (bz * 0.72, rad * 0.20),
    ]
    for i in range(len(profile) - 1):
        z0, r0 = profile[i]
        z1, r1 = profile[i + 1]
        _add_cylinder(bm, 0.0, 0.0, 0.5 * (z0 + z1), r0, r1, z1 - z0, segs=18, mat_idx=MAT_BRONZE, smooth=True)
    # Bronze clapper ball hanging inside
    _add_cylinder(bm, 0.0, 0.0, -bz * 0.74, 0.14, 0.10, 0.36, segs=10, mat_idx=MAT_BRONZE)
    # Heavy carved oak ringing headstock yoke at top
    _add_box(bm, 0.0, 0.0, bz * 0.80, bx * 1.75, by * 0.58, bz * 0.34, MAT_WALNUT, bevel=0.03)


def _build_pinnacle(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Sculpted Gothic octagonal crocket pinnacle with square chamfered plinth, tabernacle & finial."""
    rad = min(bx, by) * 0.92
    # Chamfered square base pedestal with miniature pointed gablets
    _add_box(bm, 0.0, 0.0, -bz * 0.74, rad * 1.92, rad * 1.92, bz * 0.52, MAT_LIMESTONE, bevel=0.03)
    _add_box(bm, 0.0, 0.0, -bz * 0.42, rad * 1.62, rad * 1.62, bz * 0.22, MAT_LIMESTONE, bevel=0.025)
    # Octagonal tapering Gothic spire needle
    _add_cylinder(bm, 0.0, 0.0, bz * 0.22, rad * 0.72, 0.05, bz * 1.38, segs=8, mat_idx=MAT_LIMESTONE, smooth=False)
    # 4 tiers of sculpted stone crockets climbing the 4 cardinal ribs
    for tier in range(4):
        t = (tier + 0.4) / 4.2
        z_c = -bz * 0.28 + t * (bz * 1.15)
        r_c = rad * (0.72 * (1.0 - t * 0.72) + 0.06)
        for ci in range(4):
            a = ci * (math.pi * 0.5)
            _add_box(bm, math.cos(a) * r_c, math.sin(a) * r_c, z_c, 0.14, 0.14, 0.15, MAT_LIMESTONE, bevel=0.025)
    # Apex stone fleuron / gilded bud finial
    _add_cylinder(bm, 0.0, 0.0, bz * 0.92, 0.09, 0.02, bz * 0.18, segs=6, mat_idx=MAT_BRONZE)


def _build_fb_pier(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Exterior Gothic Flying Buttress Pier: heavy damp-weathered plinth, 3 stepped setback tiers
    with sloped dripstone water-tables, corner chamfered shafts & molded pinnacle seat.
    """
    # Ground plinth (lowest 1.6m — moss & water splash zone)
    _add_box(bm, 0.0, 0.0, -bz + 0.80, bx * 2.04, by * 2.04, 1.60, MAT_LIMESTONE, bevel=0.045)
    # Lower shaft tier
    _add_box(bm, 0.0, 0.0, -bz * 0.36, bx * 1.92, by * 1.92, bz * 0.96, MAT_LIMESTONE, bevel=0.04)
    # Mid dripstone setback ledge
    _add_box(bm, 0.0, 0.0, bz * 0.12, bx * 2.02, by * 2.02, 0.28, MAT_LIMESTONE, bevel=0.035)
    # Upper slightly tapered shaft tier
    _add_box(bm, 0.0, 0.0, bz * 0.54, bx * 1.76, by * 1.76, bz * 0.82, MAT_LIMESTONE, bevel=0.04)
    # Vertical recessed Gothic panel pilasters on outer face
    for sy in (-1.0, 1.0):
        _add_box(bm, 0.0, sy * by * 0.86, 0.0, bx * 1.25, 0.22, bz * 1.85, MAT_LIMESTONE, bevel=0.025)
    # Crowning molded stone cornice platform supporting fb_pin_*
    _add_box(bm, 0.0, 0.0, bz - 0.18, bx * 2.04, by * 2.04, 0.36, MAT_LIMESTONE, bevel=0.035)


def _build_fb_arch(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """True curved Gothic Flying Buttress Rib (arc-boutant): concave arched stone soffit
    underneath, chamfered side rib mouldings & weathered sloped rainwater channel coping on top.
    Strictly within the inclined local AABB [-bx..bx, -by..by, -bz..bz]!
    """
    # Build curved arch profile in local XZ plane (span along X = 2*bx, thickness along Z = 2*bz)
    n_seg = 12
    pts_top = []
    pts_bot = []
    for i in range(n_seg + 1):
        u = -1.0 + 2.0 * (i / n_seg)  # -1..+1
        x = u * bx * 0.99
        # Gentle upward camber on top extrados, graceful concave Gothic arch curve on lower intrados
        z_top = bz * (0.94 - 0.14 * (u * u))
        z_bot = bz * (-0.10 - 0.86 * (u * u))
        pts_top.append((x, z_top))
        pts_bot.append((x, z_bot))

    # Main structural stone arch web (inner core width 1.48*by)
    poly_web = pts_top + list(reversed(pts_bot))
    _add_extruded_polygon_xz(bm, poly_web, -by * 0.74, by * 0.74, MAT_LIMESTONE, bevel=0.03)

    # Projecting weathered coping cap along the top extrados (full width 1.98*by)
    pts_cap_bot = [(x, z - 0.22) for x, z in pts_top]
    poly_cap = pts_top + list(reversed(pts_cap_bot))
    _add_extruded_polygon_xz(bm, poly_cap, -by * 0.98, by * 0.98, MAT_LIMESTONE, bevel=0.028)

    # Molded lower stone soffit arch rib along bottom intrados (width 1.88*by)
    pts_rib_top = [(x, z + 0.18) for x, z in pts_bot]
    poly_rib = pts_rib_top + list(reversed(pts_bot))
    _add_extruded_polygon_xz(bm, poly_rib, -by * 0.92, by * 0.92, MAT_LIMESTONE, bevel=0.025)

    # Carved voussoir stone relief bands stepping along the arch span
    for i in range(1, n_seg, 2):
        x, zt = pts_top[i]
        _, zb = pts_bot[i]
        _add_box(bm, x, 0.0, 0.5 * (zt + zb), 0.18, by * 1.68, max(0.22, (zt - zb) * 0.88), MAT_LIMESTONE, bevel=0.02)


def _build_clustered_column(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Gothic Nave Clustered Column (pilier cantonné): heavy cylindrical drum + 4 engaged colonnettes,
    octagonal plinth base (_0) and carved Gothic capital abacus (_1).
    """
    rad = min(bx, by)
    is_lower = pid.endswith("_0")

    # Central stone drum
    _add_cylinder(bm, 0.0, 0.0, 0.0, rad * 0.70, rad * 0.68, bz * 1.96, segs=16, mat_idx=MAT_LIMESTONE, smooth=True)
    # 4 engaged cardinal colonnette shafts
    for i in range(4):
        a = i * (math.pi * 0.5)
        _add_cylinder(
            bm,
            math.cos(a) * rad * 0.72,
            math.sin(a) * rad * 0.72,
            0.0,
            rad * 0.26,
            rad * 0.25,
            bz * 1.92,
            segs=10,
            mat_idx=MAT_LIMESTONE,
            smooth=True,
        )
    # Molded ring collars
    if is_lower:
        _add_box(bm, 0.0, 0.0, -bz + 0.26, bx * 1.98, by * 1.98, 0.52, MAT_LIMESTONE, bevel=0.04)
        _add_cylinder(bm, 0.0, 0.0, -bz + 0.62, rad * 0.98, rad * 0.86, 0.24, segs=12, mat_idx=MAT_LIMESTONE)
        _add_cylinder(bm, 0.0, 0.0, bz - 0.16, rad * 0.88, rad * 0.96, 0.30, segs=12, mat_idx=MAT_LIMESTONE)
    else:
        _add_cylinder(bm, 0.0, 0.0, -bz + 0.16, rad * 0.96, rad * 0.86, 0.30, segs=12, mat_idx=MAT_LIMESTONE)
        # Foliated flared Gothic capital + square abacus block supporting vaults
        _add_cylinder(bm, 0.0, 0.0, bz - 0.42, rad * 0.78, rad * 1.00, 0.48, segs=12, mat_idx=MAT_LIMESTONE)
        _add_box(bm, 0.0, 0.0, bz - 0.12, bx * 2.02, by * 2.02, 0.24, MAT_LIMESTONE, bevel=0.03)


def _build_aisle_wall(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Side aisle lower limestone dado wall with beveled plinth skirt & sloped sill dripstone."""
    _add_box(bm, 0.0, 0.0, 0.0, bx * 1.92, by * 1.98, bz * 1.96, MAT_LIMESTONE, bevel=0.035)
    _add_box(bm, 0.0, 0.0, -bz + 0.32, bx * 2.04, by * 2.00, 0.64, MAT_LIMESTONE, bevel=0.04)
    _add_box(bm, 0.0, 0.0, bz - 0.14, bx * 2.04, by * 2.00, 0.26, MAT_LIMESTONE, bevel=0.03)
    # Blind interior/exterior arcade pilasters
    for sy in (-0.52, 0.0, 0.52):
        _add_box(bm, 0.0, sy * by, 0.0, bx * 2.02, 0.22, bz * 1.65, MAT_LIMESTONE, bevel=0.02)


def _build_aisle_shell(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Side aisle upper stone window surround framing aisle_win_* with twin mullions & upper oculus."""
    # Window opening spans local Y in [-2.6, +2.6], local Z in [-4.4, +2.78]
    win_hy = min(by * 0.66, 2.58)
    win_z_top = min(bz * 0.64, 2.75)
    pier_w = max(0.32, by - win_hy)
    for sy in (-1.0, 1.0):
        _add_box(bm, 0.0, sy * (win_hy + pier_w * 0.5), 0.0, bx * 1.96, pier_w, bz * 1.98, MAT_LIMESTONE, bevel=0.035)
    top_h = max(0.45, bz - win_z_top)
    _add_box(bm, 0.0, 0.0, win_z_top + top_h * 0.5, bx * 1.98, by * 2.00, top_h, MAT_LIMESTONE, bevel=0.035)
    # Central stone lancet mullion + upper carved rose oculus inside window bay
    _add_box(bm, 0.0, 0.0, -bz * 0.14, bx * 1.15, 0.22, bz * 1.48, MAT_LIMESTONE, bevel=0.02)
    # Stepped cornice eaves on outer face
    _add_box(bm, 0.0, 0.0, bz - 0.16, bx * 2.06, by * 2.02, 0.30, MAT_LIMESTONE, bevel=0.03)


def _build_clerestory(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Upper Nave Clerestory wall with sculpted Gothic window piers, central mullion & cornice."""
    # Flanking piers + upper cornice + lower triforium sill
    _add_box(bm, 0.0, 0.0, -bz + 0.42, bx * 1.96, by * 1.98, 0.84, MAT_LIMESTONE, bevel=0.035)
    _add_box(bm, 0.0, 0.0, bz - 0.38, bx * 2.02, by * 2.00, 0.76, MAT_LIMESTONE, bevel=0.035)
    for sy in (-1.0, 1.0):
        _add_box(bm, 0.0, sy * (by - 0.56), 0.0, bx * 1.94, 1.12, bz * 1.94, MAT_LIMESTONE, bevel=0.03)
    # Central mullion & two glazed clerestory lancets
    _add_box(bm, 0.0, 0.0, 0.0, bx * 1.45, 0.32, bz * 1.65, MAT_LIMESTONE, bevel=0.025)
    for sy in (-by * 0.44, by * 0.44):
        _add_box(bm, 0.0, sy, 0.0, bx * 0.42, by * 0.62, bz * 1.38, MAT_GLASS_LANCET, bevel=0.01)


def _build_vault(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Pointed Gothic sexpartite ribbed vault bay with transverse & diagonal ogive stone ribs + gilded boss."""
    # Gently arched ribbed vault ceiling slab spanning [-bx..bx, -by..by, -bz..bz]
    nx, ny = 10, 4
    verts_top = []
    verts_bot = []
    for ix in range(nx + 1):
        ux = -1.0 + 2.0 * (ix / nx)
        x = ux * bx * 0.99
        arch = 1.0 - (abs(ux) ** 1.65)
        zt = bz * (-0.35 + 1.30 * arch)
        zb = zt - 0.34
        row_t = []
        row_b = []
        for iy in range(ny + 1):
            uy = -1.0 + 2.0 * (iy / ny)
            y = uy * by * 0.99
            row_t.append(bm.verts.new((x, y, zt)))
            row_b.append(bm.verts.new((x, y, zb)))
        verts_top.append(row_t)
        verts_bot.append(row_b)

    for ix in range(nx):
        for iy in range(ny):
            for quad in (
                [verts_top[ix][iy], verts_top[ix + 1][iy], verts_top[ix + 1][iy + 1], verts_top[ix][iy + 1]],
                [verts_bot[ix][iy], verts_bot[ix][iy + 1], verts_bot[ix + 1][iy + 1], verts_bot[ix + 1][iy]],
            ):
                try:
                    f = bm.faces.new(quad)
                    f.material_index = MAT_LIMESTONE
                    f.smooth = False
                except ValueError:
                    pass

    # Transverse & diagonal stone vault ribs beneath the ceiling web
    for sy in (-by * 0.92, 0.0, by * 0.92):
        _add_box(bm, 0.0, sy, 0.15 * bz, bx * 1.92, 0.28, 0.28, MAT_LIMESTONE, bevel=0.03)
    # Central sculpted gilded keystone boss
    _add_cylinder(bm, 0.0, 0.0, bz * 0.56, 0.42, 0.32, 0.28, segs=8, mat_idx=MAT_BRONZE)


def _build_lead_roof(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Weathered lead-grey zinc standing-seam roof bay + gilded Gothic ridge cresting on roof_0_*."""
    # Main lead-sheet roof deck slab
    _add_box(bm, 0.0, 0.0, -bz * 0.15, bx * 1.98, by * 1.99, bz * 1.32, MAT_LEAD_ROOF, bevel=0.025)
    # Authentic 3D raised standing-seam ribs running downslope every ~0.68m along the nave length (local Y)
    n_seams = max(4, int((by * 2.0) / 0.68))
    for i in range(n_seams + 1):
        sy = -by * 0.96 + (i / n_seams) * (by * 1.92)
        _add_box(bm, 0.0, sy, bz * 0.66, bx * 1.97, 0.075, bz * 0.48, MAT_LEAD_ROOF, bevel=0.012)
    # Horizontal roof solder joints
    for sx in (-bx * 0.48, 0.0, bx * 0.48):
        _add_box(bm, sx, 0.0, bz * 0.56, 0.06, by * 1.98, bz * 0.22, MAT_LEAD_ROOF, bevel=0.01)

    # Sculpted Gothic ridge cresting (crête de faîtage) along the upper ridge edge of roof_0_*
    if pid.startswith("roof_0_"):
        ridge_x = bx * 0.94
        _add_box(bm, ridge_x, 0.0, bz * 0.72, 0.18, by * 1.98, 0.24, MAT_BRONZE, bevel=0.02)
        n_fin = max(5, int(by * 1.8))
        for fi in range(n_fin):
            fy = -by * 0.90 + (fi / max(1, n_fin - 1)) * (by * 1.80)
            _add_cylinder(bm, ridge_x, fy, bz * 0.90, 0.10, 0.02, 0.26, segs=5, mat_idx=MAT_BRONZE)


def _build_spire_segment(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Viollet-le-Duc octagonal lead-clad central spire ('La Flèche') tiers & summit cross."""
    if pid == "spire_cross":
        # Sculpted Gothic gilded summit cross with fleur-de-lis arms
        _add_box(bm, 0.0, 0.0, 0.0, 0.26, 0.26, bz * 1.94, MAT_BRONZE, bevel=0.03)
        _add_box(bm, 0.0, 0.0, bz * 0.34, bx * 1.88, 0.24, 0.26, MAT_BRONZE, bevel=0.03)
        _add_cylinder(bm, 0.0, 0.0, bz * 0.34, 0.32, 0.32, 0.30, segs=8, mat_idx=MAT_BRONZE)
        return

    tier = int(pid.split("_")[1])
    rad = min(bx, by)
    mat_main = MAT_BRONZE if tier == 3 else MAT_LEAD_ROOF
    if tier in (0, 1):
        # Open Gothic octagonal lantern stage: base deck, central core, 8 perimeter colonnettes & finials
        _add_cylinder(bm, 0.0, 0.0, -bz + 0.25, rad * 0.98, rad * 0.94, 0.50, segs=8, mat_idx=mat_main, smooth=False)
        _add_cylinder(bm, 0.0, 0.0, bz - 0.22, rad * 0.88, rad * 0.84, 0.42, segs=8, mat_idx=mat_main, smooth=False)
        _add_cylinder(bm, 0.0, 0.0, 0.0, rad * 0.42, rad * 0.36, bz * 1.92, segs=8, mat_idx=mat_main, smooth=False)
        for i in range(8):
            a = (i / 8.0) * math.tau
            r_col = rad * 0.82
            _add_cylinder(bm, math.cos(a) * r_col, math.sin(a) * r_col, 0.0, 0.14, 0.12, bz * 1.78, segs=6, mat_idx=MAT_LEAD_ROOF)
            _add_cylinder(bm, math.cos(a) * r_col, math.sin(a) * r_col, bz * 0.88, 0.16, 0.02, 0.48, segs=5, mat_idx=MAT_BRONZE)
    else:
        # Tapering octagonal crocket needle
        r_bot = rad * 0.92
        r_top = rad * (0.48 if tier == 2 else 0.24)
        _add_cylinder(bm, 0.0, 0.0, 0.0, r_bot, r_top, bz * 1.96, segs=8, mat_idx=mat_main, smooth=False)
        # 5 rings of ascending gilded Gothic crockets
        for ring in range(5):
            t = (ring + 0.4) / 5.2
            zc = -bz * 0.82 + t * (bz * 1.64)
            rc = r_bot + (r_top - r_bot) * t + 0.06
            for ci in range(4):
                a = ci * (math.pi * 0.5)
                _add_box(bm, math.cos(a) * rc, math.sin(a) * rc, zc, 0.14, 0.14, 0.16, MAT_BRONZE, bevel=0.02)


def _build_transept_face(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Transept upper rose surround wall (local YZ plane, thickness along X) with circular rose cutout."""
    # Transept rose center is world y=13.8, face center y=14.38 -> local z = -0.58; radius = 4.05
    rose_cz = -0.58
    rose_r = 4.02
    segs = 32
    for i in range(segs):
        a0 = (i / segs) * math.tau
        a1 = ((i + 1) / segs) * math.tau
        p0_in = (math.cos(a0) * rose_r, rose_cz + math.sin(a0) * rose_r)
        p1_in = (math.cos(a1) * rose_r, rose_cz + math.sin(a1) * rose_r)

        def _ray_rect(ang: float) -> tuple[float, float]:
            ca, sa = math.cos(ang), math.sin(ang)
            ts = []
            if ca > 1e-5:
                ts.append(by / ca)
            elif ca < -1e-5:
                ts.append(-by / ca)
            if sa > 1e-5:
                ts.append((bz - rose_cz) / sa)
            elif sa < -1e-5:
                ts.append((-bz - rose_cz) / sa)
            t = min(v for v in ts if v > 0)
            return (ca * t, rose_cz + sa * t)

        quad = [p0_in, _ray_rect(a0), _ray_rect(a1), p1_in]
        _add_extruded_polygon_yz(bm, quad, -bx * 0.94, bx * 0.94, MAT_LIMESTONE, bevel=0.0)
    # Molded cornice at top of transept facade
    _add_box(bm, 0.0, 0.0, bz - 0.22, bx * 2.04, by * 2.02, 0.42, MAT_LIMESTONE, bevel=0.035)


def _build_transept_gable(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Steep triangular Gothic transept gable + pitched lead-grey cross roof behind it."""
    # Triangular limestone facade gable on outer edge
    sign_x = -1.0 if "north" in pid else 1.0
    tri_yz = [(-by * 0.98, -bz * 0.96), (by * 0.98, -bz * 0.96), (0.0, bz * 0.96)]
    _add_extruded_polygon_yz(bm, tri_yz, sign_x * bx * 0.20, sign_x * bx * 0.96, MAT_LIMESTONE, bevel=0.035)
    # Pitched lead-grey transept roof behind the limestone gable
    _add_extruded_polygon_yz(bm, tri_yz, -sign_x * bx * 0.96, sign_x * bx * 0.22, MAT_LEAD_ROOF, bevel=0.025)
    # Gilded apex finial
    _add_cylinder(bm, sign_x * bx * 0.65, 0.0, bz * 0.92, 0.18, 0.02, 0.56, segs=6, mat_idx=MAT_BRONZE)


def _build_apse_wall(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Polygonal Apse / Chevet tall lancet surround framing apse_win_*."""
    # Lower dado + upper cornice + left/right stone piers framing central apse lancet
    _add_box(bm, 0.0, 0.0, -bz * 0.72, bx * 1.98, by * 1.96, bz * 0.54, MAT_LIMESTONE, bevel=0.035)
    _add_box(bm, 0.0, 0.0, bz * 0.80, bx * 2.00, by * 2.00, bz * 0.38, MAT_LIMESTONE, bevel=0.035)
    for sx in (-1.0, 1.0):
        _add_box(bm, sx * (bx - 0.26), 0.0, 0.0, 0.52, by * 1.94, bz * 1.96, MAT_LIMESTONE, bevel=0.03)
    # Slender central stone mullion
    _add_box(bm, 0.0, 0.0, 0.04 * bz, 0.18, by * 1.35, bz * 1.12, MAT_LIMESTONE, bevel=0.02)


def _build_apse_roof_or_dome(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Chevet conical lead roof (apse_roof) or ribbed radiating Gothic apse vault (apse_dome)."""
    is_roof = pid == "apse_roof"
    mat = MAT_LEAD_ROOF if is_roof else MAT_LIMESTONE
    # Half-conical / faceted chevet dome spanning local +Y (world -Z, apse curve!)
    segs = 10
    r_x = bx * 0.98
    r_y = by * 0.98
    for i in range(segs):
        a0 = (i / segs) * math.pi
        a1 = ((i + 1) / segs) * math.pi
        # Base outer arc -> apex
        v0 = bm.verts.new((math.cos(a0) * r_x, math.sin(a0) * r_y, -bz * 0.85))
        v1 = bm.verts.new((math.cos(a1) * r_x, math.sin(a1) * r_y, -bz * 0.85))
        vtop = bm.verts.new((0.0, 0.0, bz * 0.92))
        v0_in = bm.verts.new((math.cos(a0) * r_x * 0.90, math.sin(a0) * r_y * 0.90, -bz * 0.85))
        v1_in = bm.verts.new((math.cos(a1) * r_x * 0.90, math.sin(a1) * r_y * 0.90, -bz * 0.85))
        vtop_in = bm.verts.new((0.0, 0.0, bz * 0.65))
        for tri in ([v0, v1, vtop], [v1_in, v0_in, vtop_in]):
            try:
                f = bm.faces.new(tri)
                f.material_index = mat
                f.smooth = False
            except ValueError:
                pass
        # Standing seam or vault rib along each radial spine
        if is_roof:
            am = 0.5 * (a0 + a1)
            _add_box(bm, math.cos(am) * r_x * 0.5, math.sin(am) * r_y * 0.5, 0.0, 0.14, 0.14, bz * 1.45, MAT_LEAD_ROOF, bevel=0.015)


def _build_pew(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Carved Gothic dark walnut church pew with arched bench ends, beveled seat & backrest."""
    # Bench seat
    _add_box(bm, 0.0, 0.0, -bz * 0.16, bx * 1.94, by * 1.72, 0.12, MAT_WALNUT, bevel=0.018)
    # Sloped backrest with carved top rail
    _add_box(bm, 0.0, by * 0.72, bz * 0.42, bx * 1.94, 0.11, bz * 1.08, MAT_WALNUT, bevel=0.018)
    _add_box(bm, 0.0, by * 0.72, bz * 0.94, bx * 1.96, 0.15, 0.09, MAT_WALNUT, bevel=0.015)
    # Carved arched walnut end cheeks + central support leg
    for sx in (-bx * 0.92, bx * 0.92):
        _add_box(bm, sx, 0.0, 0.0, 0.13, by * 1.88, bz * 1.94, MAT_WALNUT, bevel=0.022)
    _add_box(bm, 0.0, 0.0, -bz * 0.56, 0.12, by * 1.45, bz * 0.82, MAT_WALNUT, bevel=0.015)


def _build_candelabra(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Turned Gothic gilded bronze sanctuary candelabra with tiered base, knopped stem & tapers."""
    rad = min(bx, by)
    _add_cylinder(bm, 0.0, 0.0, -bz * 0.88, rad * 0.92, rad * 0.52, bz * 0.22, segs=12, mat_idx=MAT_BRONZE)
    _add_cylinder(bm, 0.0, 0.0, 0.0, rad * 0.24, rad * 0.18, bz * 1.56, segs=10, mat_idx=MAT_BRONZE)
    # Ornamental Gothic stem knop
    _add_cylinder(bm, 0.0, 0.0, 0.05, rad * 0.38, rad * 0.38, 0.18, segs=10, mat_idx=MAT_BRONZE)
    # Upper drip-pan dish & wax candle tapers
    _add_cylinder(bm, 0.0, 0.0, bz * 0.74, rad * 0.42, rad * 0.96, 0.14, segs=12, mat_idx=MAT_BRONZE)
    for dx in (-rad * 0.55, 0.0, rad * 0.55):
        _add_cylinder(bm, dx, 0.0, bz * 0.88, 0.045, 0.042, 0.24, segs=8, mat_idx=MAT_LIMESTONE)


def _build_high_altar(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Carved limestone & gilded Gothic bronze High Altar mensa with blind arcade frontals."""
    _add_box(bm, 0.0, 0.0, -bz + 0.12, bx * 2.02, by * 2.02, 0.24, MAT_LIMESTONE, bevel=0.025)
    _add_box(bm, 0.0, 0.0, 0.0, bx * 1.84, by * 1.76, bz * 1.56, MAT_BRONZE, bevel=0.03)
    _add_box(bm, 0.0, 0.0, bz - 0.11, bx * 2.02, by * 2.02, 0.22, MAT_LIMESTONE, bevel=0.025)
    for i in range(5):
        ax = -bx * 0.76 + (i / 4.0) * (bx * 1.52)
        _add_cylinder(bm, ax, -by * 0.90, 0.0, 0.06, 0.055, bz * 1.48, segs=8, mat_idx=MAT_BRONZE)


def _build_grand_organ(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Carved Gothic walnut Grand Organ tribune gallery & gilded facade pipe rank (faces +Y into nave)."""
    _add_box(bm, 0.0, 0.0, -bz * 0.42, bx * 1.98, by * 1.92, bz * 1.10, MAT_WALNUT, bevel=0.03)
    _add_box(bm, 0.0, 0.0, bz * 0.78, bx * 2.00, by * 1.96, bz * 0.36, MAT_WALNUT, bevel=0.025)
    for sx in (-bx * 0.92, -bx * 0.34, bx * 0.34, bx * 0.92):
        _add_box(bm, sx, by * 0.10, bz * 0.25, 0.28, by * 1.50, bz * 1.25, MAT_WALNUT, bevel=0.02)
    # Compact gilded facade pipes facing +Y (into Cathedral Nave / Gothic Title Screen camera!)
    n_pipes = 19
    for i in range(n_pipes):
        px = -bx * 0.84 + (i / (n_pipes - 1)) * (bx * 1.68)
        _add_cylinder(bm, px, by * 0.68, bz * 0.28, 0.075, 0.075, bz * 1.18, segs=8, mat_idx=MAT_BRONZE)


def _build_bridge_parapet(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Beveled Parisian limestone bridge balustrade parapet segment."""
    _add_box(bm, 0.0, 0.0, -bz + 0.12, bx * 1.96, by * 1.98, 0.24, MAT_LIMESTONE, bevel=0.025)
    _add_box(bm, 0.0, 0.0, bz - 0.10, bx * 2.02, by * 1.98, 0.20, MAT_LIMESTONE, bevel=0.025)
    for i in range(5):
        py = -by * 0.80 + (i / 4.0) * (by * 1.60)
        _add_cylinder(bm, 0.0, py, 0.0, bx * 0.56, bx * 0.48, bz * 1.56, segs=8, mat_idx=MAT_LIMESTONE)


def _build_beveled_masonry_block(bm: bmesh.types.BMesh, pid: str, bx: float, by: float, bz: float) -> None:
    """Chamfered ashlar limestone structural pier/wall with base plinth & cornice molding."""
    _add_box(bm, 0.0, 0.0, 0.0, bx * 1.96, by * 1.96, bz * 1.98, MAT_LIMESTONE, bevel=0.04)
    if bz > 2.0:
        _add_box(bm, 0.0, 0.0, -bz + 0.30, bx * 2.04, by * 2.04, 0.60, MAT_LIMESTONE, bevel=0.035)
        _add_box(bm, 0.0, 0.0, bz - 0.18, bx * 2.04, by * 2.04, 0.34, MAT_LIMESTONE, bevel=0.03)


def build_piece_bmesh(piece: dict) -> bmesh.types.BMesh:
    """Dispatch exact Gothic high-detail geometry builder for a ``notre_dame_layout.json`` piece."""
    pid = piece["id"]
    bx, by, bz = three_size_to_blender(piece["halfExtents"])
    bm = bmesh.new()

    if pid.startswith("west_pier_"):
        _build_west_pier(bm, pid, bx, by, bz)
    elif pid.startswith("west_portal_arch_"):
        _build_west_portal_arch(bm, pid, bx, by, bz)
    elif pid.startswith("west_portal_gable_"):
        _build_west_portal_gable(bm, pid, bx, by, bz)
    elif pid.startswith("west_gallery_"):
        _build_west_gallery(bm, pid, bx, by, bz)
    elif pid.startswith("west_wall_"):
        _build_west_wall(bm, pid, bx, by, bz)
    elif pid.endswith("_frame_ring"):
        _build_rose_frame(bm, pid, bx, by, bz)
    elif piece["materialType"] == "glass":
        _build_stained_glass(bm, pid, bx, by, bz)
    elif pid.startswith("west_chimera_"):
        _build_west_chimera(bm, pid, bx, by, bz)
    elif pid.startswith(("tower_N_p_", "tower_S_p_")):
        _build_tower_pier(bm, pid, bx, by, bz)
    elif pid.startswith(("tower_N_beam_", "tower_S_beam_")):
        _build_tower_beam(bm, pid, bx, by, bz)
    elif pid.endswith("_crown"):
        _build_tower_crown(bm, pid, bx, by, bz)
    elif pid.endswith("_bell"):
        _build_tower_bell(bm, pid, bx, by, bz)
    elif "_pinnacle_" in pid or pid.startswith("fb_pin_"):
        _build_pinnacle(bm, pid, bx, by, bz)
    elif pid.startswith("fb_pier_"):
        _build_fb_pier(bm, pid, bx, by, bz)
    elif pid.startswith("fb_arch_"):
        _build_fb_arch(bm, pid, bx, by, bz)
    elif pid.startswith("col_"):
        _build_clustered_column(bm, pid, bx, by, bz)
    elif pid.startswith("aisle_wall_"):
        _build_aisle_wall(bm, pid, bx, by, bz)
    elif pid.startswith("aisle_shell_"):
        _build_aisle_shell(bm, pid, bx, by, bz)
    elif pid.startswith("clerestory_"):
        _build_clerestory(bm, pid, bx, by, bz)
    elif pid.startswith("vault_"):
        _build_vault(bm, pid, bx, by, bz)
    elif pid.startswith("roof_"):
        _build_lead_roof(bm, pid, bx, by, bz)
    elif pid.startswith("spire_"):
        _build_spire_segment(bm, pid, bx, by, bz)
    elif pid.startswith("transept_face_"):
        _build_transept_face(bm, pid, bx, by, bz)
    elif pid.startswith("transept_gable_"):
        _build_transept_gable(bm, pid, bx, by, bz)
    elif pid.startswith("apse_wall_"):
        _build_apse_wall(bm, pid, bx, by, bz)
    elif pid in ("apse_roof", "apse_dome"):
        _build_apse_roof_or_dome(bm, pid, bx, by, bz)
    elif pid.startswith("pew_"):
        _build_pew(bm, pid, bx, by, bz)
    elif pid.startswith("candelabra_"):
        _build_candelabra(bm, pid, bx, by, bz)
    elif pid == "high_altar_table":
        _build_high_altar(bm, pid, bx, by, bz)
    elif pid == "grand_organ":
        _build_grand_organ(bm, pid, bx, by, bz)
    elif pid.startswith("bridge_parapet_"):
        _build_bridge_parapet(bm, pid, bx, by, bz)
    else:
        _build_beveled_masonry_block(bm, pid, bx, by, bz)

    # For transept_rose_* objects rotated +/-90deg around Z, local X/Y swap relative to world-aligned halfExtents
    if pid.startswith("transept_rose_"):
        clamp_bx, clamp_by, clamp_bz = by, bx, bz
    else:
        clamp_bx, clamp_by, clamp_bz = bx, by, bz
    _clamp_bmesh_to_aabb(bm, clamp_bx, clamp_by, clamp_bz, margin_ratio=1.045)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    return bm


# =============================================================================
# 3. PROCEDURAL CATHEDRAL STAINED GLASS TEXTURES (DARK DAY + WARM NIGHT EMISSIVE)
# =============================================================================


def _generate_stained_glass_maps(variant: str, size: int = 512) -> tuple[Path, Path]:
    """Generate paired (dark daytime reflective albedo PNG, warm nocturnal jewel emissive mask PNG).

    Daytime baseColor is intentionally dark & deep-toned so exterior glass reflects the 2K HDRI
    sky like authentic cathedral leaded glass; emissive mask carries rich Gothic jewel colors
    framed by black lead cames, modulated smoothly by Three.js time-of-day.
    """
    TEX_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    albedo_path = TEX_CACHE_DIR / f"cathedral_glass_{variant}_albedo.png"
    emissive_path = TEX_CACHE_DIR / f"cathedral_glass_{variant}_emissive.png"
    if albedo_path.exists() and emissive_path.exists():
        return albedo_path, emissive_path

    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    u = (xx + 0.5) / size
    v = (yy + 0.5) / size

    if variant in ("west", "north", "south"):
        dx = (u - 0.5) * 2.0
        dy = (v - 0.5) * 2.0
        r = np.sqrt(dx * dx + dy * dy)
        ang = np.arctan2(dy, dx)

        # Gothic rose radial spokes + concentric leaded rings + quatrefoil petal cells
        spoke = np.abs(np.sin(ang * 12.0))
        sub_spoke = np.abs(np.sin(ang * 24.0))
        ring_lead = (
            (np.abs(r - 0.22) < 0.025)
            | (np.abs(r - 0.55) < 0.028)
            | (np.abs(r - 0.88) < 0.032)
            | (r > 0.96)
        )
        lead_mask = (spoke < 0.09) | ((r > 0.52) & (sub_spoke < 0.07)) | ring_lead

        sector = np.floor(((ang + math.pi) / math.tau) * 24.0).astype(np.int32)
        ring_idx = np.where(r < 0.24, 0, np.where(r < 0.56, 1, 2))
        cell_hash = (sector * 7 + ring_idx * 13) % 5

        if variant == "west":
            # Deep Chartres blue, warm gold, ruby & violet
            pal = np.array([
                [0.24, 0.42, 0.92],
                [0.92, 0.64, 0.20],
                [0.82, 0.22, 0.26],
                [0.34, 0.52, 0.95],
                [0.86, 0.72, 0.34],
            ], dtype=np.float32)
        elif variant == "north":
            # Royal violet, sapphire & rose ruby
            pal = np.array([
                [0.52, 0.28, 0.88],
                [0.22, 0.42, 0.92],
                [0.86, 0.22, 0.44],
                [0.72, 0.44, 0.90],
                [0.92, 0.68, 0.28],
            ], dtype=np.float32)
        else:
            # South Rose: warm ruby, amber gold, emerald & sapphire
            pal = np.array([
                [0.92, 0.54, 0.20],
                [0.86, 0.24, 0.28],
                [0.26, 0.62, 0.48],
                [0.96, 0.76, 0.32],
                [0.30, 0.46, 0.86],
            ], dtype=np.float32)

        jewel = pal[cell_hash]
        # Subtle warm glass depth variation & hand-blown glass ripple
        ripple = 0.84 + 0.16 * np.sin(r * 38.0 + ang * 6.0)
        emissive_rgb = jewel * ripple[:, :, None]
        # Warm candlelight shift in emissive so night glow looks golden-amber interior lit
        emissive_rgb *= np.array([1.08, 0.88, 0.68], dtype=np.float32)[None, None, :]
        # Daytime exterior glass is deep smoky charcoal-stained glass (reflects 2K sky HDRI via low roughness!)
        albedo_rgb = 0.018 + jewel * 0.055

        emissive_rgb[lead_mask] = np.array([0.002, 0.002, 0.003], dtype=np.float32)
        albedo_rgb[lead_mask] = np.array([0.022, 0.022, 0.026], dtype=np.float32)
    else:
        # Tall Gothic leaded diamond-quarry lancet stained glass
        d1 = np.abs(((u * 10.0 + v * 16.0) % 1.0) - 0.5)
        d2 = np.abs(((u * 10.0 - v * 16.0) % 1.0) - 0.5)
        lead_mask = (d1 < 0.045) | (d2 < 0.045) | (np.abs(u - 0.5) < 0.025) | (u < 0.04) | (u > 0.96)
        pane_id = (np.floor(u * 10.0).astype(np.int32) * 5 + np.floor(v * 16.0).astype(np.int32) * 3) % 4
        pal = np.array([
            [0.86, 0.58, 0.22],
            [0.28, 0.46, 0.88],
            [0.78, 0.26, 0.30],
            [0.92, 0.72, 0.36],
        ], dtype=np.float32)
        jewel = pal[pane_id]
        # Border bands + central medallion warmth
        center_glow = np.exp(-(((u - 0.5) * 2.2) ** 2 + ((v - 0.55) * 1.4) ** 2))
        emissive_rgb = jewel * (0.68 + 0.42 * center_glow[:, :, None]) * np.array([1.10, 0.90, 0.68], dtype=np.float32)
        albedo_rgb = 0.018 + jewel * 0.055
        emissive_rgb[lead_mask] = np.array([0.002, 0.002, 0.003], dtype=np.float32)
        albedo_rgb[lead_mask] = np.array([0.022, 0.022, 0.026], dtype=np.float32)

    def _save_png(rgb_arr: np.ndarray, dest: Path) -> None:
        rgba = np.ones((size, size, 4), dtype=np.float32)
        rgba[:, :, :3] = np.clip(rgb_arr, 0.0, 1.0)
        img = bpy.data.images.new(dest.stem, width=size, height=size, alpha=False, float_buffer=False)
        img.colorspace_settings.name = "Non-Color"
        img.pixels.foreach_set(rgba.ravel())
        img.filepath_raw = str(dest)
        img.file_format = "PNG"
        img.save()
        bpy.data.images.remove(img)

    _save_png(albedo_rgb, albedo_path)
    _save_png(emissive_rgb, emissive_path)
    return albedo_path, emissive_path


def _create_stained_glass_material(name: str, variant: str) -> bpy.types.Material:
    albedo_path, emissive_path = _generate_stained_glass_maps(variant, size=512)
    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (520, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (200, 0)
    # Dark sky-reflective architectural glass in daylight; low roughness reflects Poly Haven HDRI sky!
    bsdf.inputs["Metallic"].default_value = 0.18
    bsdf.inputs["Roughness"].default_value = 0.08
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.92
    if "Emission Strength" in bsdf.inputs:
        # Subtle daytime interior glow (0.10); Three.js smoothly raises to ~0.82 on Rainy Night!
        bsdf.inputs["Emission Strength"].default_value = 0.10

    uv_node = nt.nodes.new("ShaderNodeUVMap")
    uv_node.uv_map = "UVMap"
    uv_node.location = (-460, 0)

    tex_alb = nt.nodes.new("ShaderNodeTexImage")
    tex_alb.location = (-160, 180)
    img_alb = bpy.data.images.load(str(albedo_path), check_existing=True)
    img_alb.colorspace_settings.name = "sRGB"
    img_alb.pack()
    tex_alb.image = img_alb

    tex_em = nt.nodes.new("ShaderNodeTexImage")
    tex_em.location = (-160, -140)
    img_em = bpy.data.images.load(str(emissive_path), check_existing=True)
    img_em.colorspace_settings.name = "sRGB"
    img_em.pack()
    tex_em.image = img_em

    nt.links.new(uv_node.outputs["UV"], tex_alb.inputs["Vector"])
    nt.links.new(uv_node.outputs["UV"], tex_em.inputs["Vector"])
    nt.links.new(tex_alb.outputs["Color"], bsdf.inputs["Base Color"])
    if "Emission Color" in bsdf.inputs:
        nt.links.new(tex_em.outputs["Color"], bsdf.inputs["Emission Color"])
    elif "Emission" in bsdf.inputs:
        nt.links.new(tex_em.outputs["Color"], bsdf.inputs["Emission"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    return mat


def build_cathedral_materials() -> tuple[list[bpy.types.Material], bpy.types.Material, list[dict]]:
    """Create all shared PBR materials for Notre-Dame + fresh interior stone cut-face material."""
    polyhaven_metas: list[dict] = []

    mat_limestone, meta_stone = build_polyhaven_material(
        asset_id="sandstone_blocks_08",
        material_name="Cathedral_Limestone",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(0.55, 0.55),
        tint_hex="#d6c8b0",
        highlight_hex="#e6dcc9",
        tint_tag="nd_lutetian_limestone",
        metallic=0.0,
        roughness_range=(0.72, 0.92),
        normal_strength=0.95,
    )
    polyhaven_metas.append(meta_stone)

    # Freshly fractured lighter, rougher interior limestone for Cell Fracture cut faces!
    mat_limestone_fresh, meta_fresh = build_polyhaven_material(
        asset_id="sandstone_blocks_05",
        material_name="Cathedral_Limestone_Fresh",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.25, 1.25),
        tint_hex="#efe7d6",
        highlight_hex="#f7f2e6",
        tint_tag="nd_fresh_cut_limestone",
        metallic=0.0,
        roughness_range=(0.88, 0.98),
        normal_strength=1.25,
    )
    polyhaven_metas.append(meta_fresh)

    mat_lead_roof, meta_lead = build_polyhaven_material(
        asset_id="box_profile_metal_sheet",
        material_name="Cathedral_Lead_Roof",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(0.70, 0.70),
        tint_hex="#545e6b",
        highlight_hex="#7d8998",
        tint_tag="nd_lead_grey_roof",
        metallic=0.62,
        roughness_range=(0.38, 0.58),
        normal_strength=0.80,
    )
    polyhaven_metas.append(meta_lead)

    mat_bronze, meta_bronze = build_polyhaven_material(
        asset_id="metal_plate_02",
        material_name="Cathedral_Bronze_Gold",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.10, 1.10),
        tint_hex="#c69d4e",
        highlight_hex="#e3c47d",
        tint_tag="nd_gilded_bronze",
        metallic=0.84,
        roughness_range=(0.28, 0.44),
        normal_strength=0.65,
    )
    polyhaven_metas.append(meta_bronze)

    mat_walnut, meta_wood = build_polyhaven_material(
        asset_id="wood_planks",
        material_name="Cathedral_Wood_Walnut",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(0.90, 0.90),
        tint_hex="#4e3423",
        highlight_hex="#6d4b34",
        tint_tag="nd_gothic_walnut",
        metallic=0.0,
        roughness_range=(0.52, 0.74),
        normal_strength=0.80,
    )
    polyhaven_metas.append(meta_wood)

    # Dark weathered belfry acoustic louver wood/slate
    mat_louver = bpy.data.materials.new("Cathedral_Belfry_Louver")
    mat_louver.use_nodes = True
    bsdf_l = mat_louver.node_tree.nodes.get("Principled BSDF")
    if bsdf_l:
        bsdf_l.inputs["Base Color"].default_value = (0.045, 0.042, 0.040, 1.0)
        bsdf_l.inputs["Roughness"].default_value = 0.86
        bsdf_l.inputs["Metallic"].default_value = 0.05

    mat_glass_west = _create_stained_glass_material("Cathedral_StainedGlass_West", "west")
    mat_glass_north = _create_stained_glass_material("Cathedral_StainedGlass_North", "north")
    mat_glass_south = _create_stained_glass_material("Cathedral_StainedGlass_South", "south")
    mat_glass_lancet = _create_stained_glass_material("Cathedral_StainedGlass_Lancet", "lancet")

    materials = [
        mat_limestone,
        mat_lead_roof,
        mat_bronze,
        mat_walnut,
        mat_louver,
        mat_glass_west,
        mat_glass_north,
        mat_glass_south,
        mat_glass_lancet,
    ]
    return materials, mat_limestone_fresh, polyhaven_metas


def _project_glass_planar_uv0(mesh: bpy.types.Mesh, bx: float, by: float, bz: float) -> None:
    """Assign exact [0..1] face-normalized UV0 on stained-glass panes so rose/lancet motifs center cleanly."""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    uv_layer = bm.loops.layers.uv.get("UVMap")
    if uv_layer is None:
        uv_layer = bm.loops.layers.uv.new("UVMap")
    thin_x = bx < by * 0.5
    inv_u = 0.5 / max(by if thin_x else bx, 1e-4)
    inv_v = 0.5 / max(bz, 1e-4)
    for f in bm.faces:
        for loop in f.loops:
            co = loop.vert.co
            u = (co.y if thin_x else co.x) * inv_u + 0.5
            v = co.z * inv_v + 0.5
            loop[uv_layer].uv = (max(0.0, min(1.0, u)), max(0.0, min(1.0, v)))
    bm.to_mesh(mesh)
    bm.free()


# =============================================================================
# 4. CYCLES GPU CATHEDRAL WEATHERING & AO BAKE (R=AO, G=CURVATURE, B=RAIN+MOSS)
# =============================================================================


def _build_cathedral_weathering_bake_material(bake_img: bpy.types.Image) -> bpy.types.Material:
    """Bake vertical Parisian rain streaks + lower 0..2.5m moss/damp water stain + crevice soot."""
    mat = bpy.data.materials.new("_TmpBake_CathedralWeathering")
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep_pos = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep_pos.inputs["Vector"])

    # 1. Lower base moss & rising damp water stain (world Z = 0..2.6m)
    moss_height = nt.nodes.new("ShaderNodeMapRange")
    moss_height.clamp = True
    moss_height.inputs["From Min"].default_value = 0.20
    moss_height.inputs["From Max"].default_value = 2.60
    moss_height.inputs["To Min"].default_value = 0.92
    moss_height.inputs["To Max"].default_value = 0.0
    nt.links.new(sep_pos.outputs["Z"], moss_height.inputs["Value"])

    # Organic moss blotch noise
    moss_noise = nt.nodes.new("ShaderNodeTexNoise")
    moss_noise.inputs["Scale"].default_value = 0.85
    moss_noise.inputs["Detail"].default_value = 5.0
    moss_noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(geom.outputs["Position"], moss_noise.inputs["Vector"])

    moss_mul = nt.nodes.new("ShaderNodeMath")
    moss_mul.operation = "MULTIPLY"
    nt.links.new(moss_height.outputs["Result"], moss_mul.inputs[0])
    nt.links.new(moss_noise.outputs["Fac"], moss_mul.inputs[1])

    # 2. Vertical Parisian rainwater streaks (anisotropic X/Y stretched noise along vertical Z!)
    rain_vec = nt.nodes.new("ShaderNodeVectorMath")
    rain_vec.operation = "MULTIPLY"
    rain_vec.inputs[1].default_value = (1.35, 1.35, 0.14)
    nt.links.new(geom.outputs["Position"], rain_vec.inputs[0])

    rain_noise = nt.nodes.new("ShaderNodeTexNoise")
    rain_noise.inputs["Scale"].default_value = 1.6
    rain_noise.inputs["Detail"].default_value = 6.0
    rain_noise.inputs["Roughness"].default_value = 0.68
    nt.links.new(rain_vec.outputs["Vector"], rain_noise.inputs["Vector"])

    rain_map = nt.nodes.new("ShaderNodeMapRange")
    rain_map.clamp = True
    rain_map.inputs["From Min"].default_value = 0.44
    rain_map.inputs["From Max"].default_value = 0.78
    rain_map.inputs["To Min"].default_value = 0.0
    rain_map.inputs["To Max"].default_value = 0.78
    nt.links.new(rain_noise.outputs["Fac"], rain_map.inputs["Value"])

    # Attenuate rain streaks on horizontal roof/floor surfaces (strongest on vertical stone walls)
    sep_n = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Normal"], sep_n.inputs["Vector"])
    abs_nz = nt.nodes.new("ShaderNodeMath")
    abs_nz.operation = "ABSOLUTE"
    nt.links.new(sep_n.outputs["Z"], abs_nz.inputs[0])
    vert_mask = nt.nodes.new("ShaderNodeMapRange")
    vert_mask.clamp = True
    vert_mask.inputs["From Min"].default_value = 0.25
    vert_mask.inputs["From Max"].default_value = 0.85
    vert_mask.inputs["To Min"].default_value = 1.0
    vert_mask.inputs["To Max"].default_value = 0.18
    nt.links.new(abs_nz.outputs["Value"], vert_mask.inputs["Value"])

    rain_vert = nt.nodes.new("ShaderNodeMath")
    rain_vert.operation = "MULTIPLY"
    nt.links.new(rain_map.outputs["Result"], rain_vert.inputs[0])
    nt.links.new(vert_mask.outputs["Result"], rain_vert.inputs[1])

    # 3. Cavity grime (1 - short-range AO)
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 4
    ao.only_local = False
    ao.inputs["Distance"].default_value = 0.55
    inv_ao = nt.nodes.new("ShaderNodeMath")
    inv_ao.operation = "SUBTRACT"
    inv_ao.use_clamp = True
    inv_ao.inputs[0].default_value = 1.0
    nt.links.new(ao.outputs["AO"], inv_ao.inputs[1])

    cav_mul = nt.nodes.new("ShaderNodeMath")
    cav_mul.operation = "MULTIPLY"
    cav_mul.inputs[1].default_value = 0.65
    nt.links.new(inv_ao.outputs["Value"], cav_mul.inputs[0])

    # Combine: max(moss, rain_streaks, cavity_grime)
    comb1 = nt.nodes.new("ShaderNodeMath")
    comb1.operation = "MAXIMUM"
    nt.links.new(moss_mul.outputs["Value"], comb1.inputs[0])
    nt.links.new(rain_vert.outputs["Value"], comb1.inputs[1])

    comb_all = nt.nodes.new("ShaderNodeMath")
    comb_all.operation = "MAXIMUM"
    comb_all.use_clamp = True
    nt.links.new(comb1.outputs["Value"], comb_all.inputs[0])
    nt.links.new(cav_mul.outputs["Value"], comb_all.inputs[1])

    nt.links.new(comb_all.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out.inputs["Surface"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _pack_shelf_tiles(weights: list[float], pad: float = 0.0025) -> list[tuple[float, float, float, float]]:
    """Fast deterministic area-proportional 2D shelf packer mapping N items into non-overlapping [0,1]^2 tiles."""
    n = len(weights)
    if n == 0:
        return []
    # Clamp extreme weight ratios so even tiny finials get crisp texels while large walls get generous space
    clamped = [max(0.25, min(25.0, math.sqrt(max(w, 0.05)))) for w in weights]
    order = sorted(range(n), key=lambda i: clamped[i], reverse=True)

    # Binary search global scale factor so all padded squares pack cleanly inside [0..1] x [0..1]
    def _try_pack(scale: float) -> list[tuple[float, float, float, float]] | None:
        out = [(0.0, 0.0, 0.0, 0.0)] * n
        x = pad
        y = pad
        row_h = 0.0
        for idx in order:
            s = clamped[idx] * scale
            if s > 1.0 - 2.0 * pad:
                return None
            if x + s + pad > 1.0:
                x = pad
                y += row_h + pad
                row_h = 0.0
            if y + s + pad > 1.0:
                return None
            out[idx] = (x, y, x + s, y + s)
            x += s + pad
            if s > row_h:
                row_h = s
        return out

    lo, hi = 1e-4, 1.0
    best = None
    for _ in range(24):
        mid = 0.5 * (lo + hi)
        res = _try_pack(mid)
        if res is not None:
            best = res
            lo = mid
        else:
            hi = mid
    if best is None:
        # Uniform grid fallback
        cols = int(math.ceil(math.sqrt(n)))
        step = 1.0 / cols
        best = []
        for i in range(n):
            r, c = divmod(i, cols)
            best.append((c * step + pad, r * step + pad, (c + 1) * step - pad, (r + 1) * step - pad))
    return best


def _bake_cathedral_shared_mask(
    bake_targets: list[bpy.types.Object],
    materials_to_wire: list[bpy.types.Material],
    out_mask_path: Path,
    resolution: int = 2048,
) -> dict:
    """Fast GPU Cycles UV1 baker for 235+ objects (~5s total on RTX 5060 OPTIX):
    1. Per-object Smart UV Project into [0..1] (avoids O(N^2) multi-object island packing).
    2. Area-weighted 2D shelf packing assigns every object a non-overlapping tile in [0..1]^2.
    3. Joins a temporary copy into ONE mesh so Cycles runs exactly 3 GPU bakes (AO, Curvature,
       Rain+Moss) instead of 705 per-object bakes!
    """
    from blender.lib.bake import _build_ao_bake_material, _build_curvature_bake_material, compute_surface_area_m2

    out_mask_path.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    gpu_info = configure_cycles_gpu(scene=scene, samples=8, use_denoising=False)

    t0 = time.perf_counter()
    print(f"[notre_dame] Unwrapping UVMap_AO across {len(bake_targets)} pieces...", flush=True)

    # 1. Per-object Smart UV Project (fast ~1.5s for 235 small meshes) + surface area computation
    areas = [compute_surface_area_m2(obj) for obj in bake_targets]
    tiles = _pack_shelf_tiles(areas, pad=0.002)

    for obj, (u0, v0, u1, v1) in zip(bake_targets, tiles):
        mesh = obj.data
        if "UVMap_AO" not in mesh.uv_layers:
            mesh.uv_layers.new(name="UVMap_AO")
        uv1 = mesh.uv_layers["UVMap_AO"]
        mesh.uv_layers.active = uv1
        mesh.uv_layers.active_index = mesh.uv_layers.find("UVMap_AO")

        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(
            angle_limit=math.radians(66.0),
            island_margin=0.02,
            area_weight=0.0,
            correct_aspect=True,
            scale_to_bounds=True,
        )
        bpy.ops.object.mode_set(mode="OBJECT")

        # Affine-map object's [0..1]^2 UV1 into its non-overlapping shelf tile
        du = u1 - u0
        dv = v1 - v0
        uv1_data = mesh.uv_layers["UVMap_AO"].data
        for loop_uv in uv1_data:
            uv = loop_uv.uv
            loop_uv.uv = (u0 + uv[0] * du, v0 + uv[1] * dv)

        # Restore UV0 as active render UV on source object
        uv0 = mesh.uv_layers.get("UVMap")
        if uv0:
            mesh.uv_layers.active = uv0
            uv0.active_render = True

    t_uv = time.perf_counter() - t0
    print(f"[notre_dame] UV1 atlas packed in {t_uv:.2f}s; joining temporary single bake mesh...", flush=True)

    # 2. Build ONE joined world-space temporary mesh copy (preserving exact UVMap_AO) for 3-pass GPU bake
    merged_bm = bmesh.new()
    uv_layer_dst = merged_bm.loops.layers.uv.new("UVMap_AO")
    for obj in bake_targets:
        src_bm = bmesh.new()
        src_bm.from_mesh(obj.data)
        src_uv = src_bm.loops.layers.uv.get("UVMap_AO")
        src_bm.transform(obj.matrix_world)
        src_bm.verts.index_update()
        vmap = {v.index: merged_bm.verts.new(v.co) for v in src_bm.verts}
        for f in src_bm.faces:
            try:
                nf = merged_bm.faces.new([vmap[v.index] for v in f.verts])
                nf.smooth = f.smooth
                if src_uv is not None:
                    for sl, dl in zip(f.loops, nf.loops):
                        dl[uv_layer_dst].uv = sl[src_uv].uv
            except ValueError:
                pass
        src_bm.free()

    bake_mesh = bpy.data.meshes.new("_TmpMergedCathedralBake")
    merged_bm.to_mesh(bake_mesh)
    merged_bm.free()
    bake_obj = bpy.data.objects.new("_TmpMergedCathedralBake", bake_mesh)
    scene.collection.objects.link(bake_obj)

    orig_hide_render = {o: o.hide_render for o in bpy.data.objects}
    orig_samples = scene.cycles.samples
    orig_denoise = scene.cycles.use_denoising

    # Hide individual pieces so Cycles only rays/bakes against the unified mesh (zero coplanar Z-fighting!)
    for o in bpy.data.objects:
        o.hide_render = o != bake_obj

    img_ao = bpy.data.images.new("_NDBake_AO", width=resolution, height=resolution, alpha=False, float_buffer=True)
    img_curv = bpy.data.images.new("_NDBake_Curv", width=resolution, height=resolution, alpha=False, float_buffer=True)
    img_weath = bpy.data.images.new("_NDBake_Weath", width=resolution, height=resolution, alpha=False, float_buffer=True)

    mat_ao = _build_ao_bake_material(img_ao, only_local=False, distance=1.85, samples=8)
    mat_curv = _build_curvature_bake_material(img_curv, bevel_radius=0.04)
    mat_weath = _build_cathedral_weathering_bake_material(img_weath)

    def _single_bake(tmp_mat: bpy.types.Material, samples: int, margin: int, tag: str) -> None:
        tb = time.perf_counter()
        scene.cycles.samples = samples
        bake_obj.data.materials.clear()
        bake_obj.data.materials.append(tmp_mat)
        bpy.ops.object.select_all(action="DESELECT")
        bake_obj.select_set(True)
        bpy.context.view_layer.objects.active = bake_obj
        bpy.ops.object.bake(type="EMIT", uv_layer="UVMap_AO", margin=margin, use_clear=True)
        print(f"[notre_dame] Cycles GPU bake {tag} done in {time.perf_counter() - tb:.2f}s", flush=True)

    t_bake = time.perf_counter()
    try:
        scene.cycles.use_denoising = False
        _single_bake(mat_ao, samples=8, margin=4, tag="R=AO")
        _single_bake(mat_curv, samples=4, margin=4, tag="G=Curvature")
        _single_bake(mat_weath, samples=4, margin=4, tag="B=Rain+Moss")

        n_pix = resolution * resolution
        buf_ao = np.empty(n_pix * 4, dtype=np.float32)
        buf_curv = np.empty(n_pix * 4, dtype=np.float32)
        buf_weath = np.empty(n_pix * 4, dtype=np.float32)
        img_ao.pixels.foreach_get(buf_ao)
        img_curv.pixels.foreach_get(buf_curv)
        img_weath.pixels.foreach_get(buf_weath)

        r_chan = np.clip(buf_ao[0::4], 0.0, 1.0)
        g_chan = np.clip(buf_curv[0::4], 0.0, 1.0)
        b_chan = np.clip(buf_weath[0::4], 0.0, 1.0)

        packed = np.ones((n_pix, 4), dtype=np.float32)
        packed[:, 0] = r_chan
        packed[:, 1] = g_chan
        packed[:, 2] = b_chan

        mask_img = bpy.data.images.new(out_mask_path.stem, width=resolution, height=resolution, alpha=False, float_buffer=False)
        mask_img.colorspace_settings.name = "Non-Color"
        mask_img.pixels.foreach_set(packed.ravel())
        mask_img.filepath_raw = str(out_mask_path)
        mask_img.file_format = "PNG"
        mask_img.save()
        bpy.data.images.remove(mask_img)

        loaded_mask = bpy.data.images.load(str(out_mask_path), check_existing=False)
        loaded_mask.colorspace_settings.name = "Non-Color"
        loaded_mask.pack()

        channel_stats = {
            "R_ao": {"min": float(r_chan.min()), "mean": float(r_chan.mean()), "max": float(r_chan.max())},
            "G_curvature": {"min": float(g_chan.min()), "mean": float(g_chan.mean()), "max": float(g_chan.max())},
            "B_rain_moss": {"min": float(b_chan.min()), "mean": float(b_chan.mean()), "max": float(b_chan.max())},
        }
    finally:
        for o, hr in orig_hide_render.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass
        scene.cycles.samples = orig_samples
        scene.cycles.use_denoising = orig_denoise
        bpy.data.objects.remove(bake_obj, do_unlink=True)
        bpy.data.meshes.remove(bake_mesh)
        for tmp_m in (mat_ao, mat_curv, mat_weath):
            if tmp_m.users == 0:
                bpy.data.materials.remove(tmp_m)
        for tmp_i in (img_ao, img_curv, img_weath):
            bpy.data.images.remove(tmp_i)

    elapsed = time.perf_counter() - t_bake
    wired_names = []
    for mat in materials_to_wire:
        wire_gltf_occlusion_mask(mat, loaded_mask, uv1_name="UVMap_AO")
        wired_names.append(mat.name)

    return {
        "mask_path": str(out_mask_path),
        "mask_image_name": loaded_mask.name,
        "resolution": resolution,
        "bake_seconds": round(elapsed, 3),
        "mode": "scene",
        "gpu_backend": gpu_info["backend"],
        "wired_materials": wired_names,
        "channel_stats": channel_stats,
    }


# =============================================================================
# 5. GOLDEN HOUR CYCLES PREVIEW RENDERER
# =============================================================================


def _render_cathedral_preview(out_png: Path) -> Path:
    """Render an iconic Golden Hour three-quarter West Facade & Flying Buttress Cycles preview."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    configure_cycles_gpu(scene=scene, samples=48, use_denoising=True)
    scene.render.engine = "CYCLES"
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"

    # Temporary ground plinth & golden-hour Nishita sky + sun for beauty preview
    tmp_objs = []
    bpy.ops.mesh.primitive_plane_add(size=180.0, location=(0.0, 0.0, 0.0))
    ground = bpy.context.active_object
    ground.name = "_TmpPreviewGround"
    gmat = bpy.data.materials.new("_TmpPreviewParvisMat")
    gmat.use_nodes = True
    bsdf = gmat.node_tree.nodes.get("Principled BSDF")
    if bsdf:
        bsdf.inputs["Base Color"].default_value = (0.32, 0.29, 0.26, 1.0)
        bsdf.inputs["Roughness"].default_value = 0.85
    ground.data.materials.append(gmat)
    tmp_objs.append(ground)

    # Golden Hour low raking sun from southwest (matches Three.js sunPos [-92, 19.5, 48] -> Blender [-92, -48, 19.5])
    sun_data = bpy.data.lights.new("_TmpPreviewSun", type="SUN")
    sun_data.energy = 4.2
    sun_data.color = (1.0, 0.72, 0.45)
    sun_data.angle = math.radians(1.5)
    sun_obj = bpy.data.objects.new("_TmpPreviewSun", sun_data)
    scene.collection.objects.link(sun_obj)
    sun_dir = Vector((-92.0, -48.0, 19.5)).normalized()
    sun_obj.rotation_euler = (-sun_dir).to_track_quat("-Z", "Y").to_euler()
    tmp_objs.append(sun_obj)

    # Warm-cool twilight world fill
    world = bpy.data.worlds.new("_TmpPreviewWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.45, 0.38, 0.36, 1.0)
        bg.inputs["Strength"].default_value = 0.65
    orig_world = scene.world
    scene.world = world

    # Three-quarter heroic camera framing FULL West Facade, Twin Towers, Crowns, Flying Buttresses & Central Spire
    cam_data = bpy.data.cameras.new("_TmpPreviewCam")
    cam_data.lens = 28.0
    cam_data.clip_end = 400.0
    cam_obj = bpy.data.objects.new("_TmpPreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = Vector((-44.0, -70.0, 22.0))
    target = Vector((0.0, 6.0, 22.5))
    cam_obj.rotation_euler = (target - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
    orig_cam = scene.camera
    scene.camera = cam_obj
    tmp_objs.append(cam_obj)

    try:
        scene.render.filepath = str(out_png)
        bpy.ops.render.render(write_still=True)
    finally:
        scene.camera = orig_cam
        scene.world = orig_world
        for o in tmp_objs:
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.worlds.remove(world)
        bpy.data.materials.remove(gmat)

    return out_png


# =============================================================================
# 6. MAIN CATHEDRAL BUILDER ENTRYPOINT
# =============================================================================


def build_notre_dame_cathedral(
    bake_resolution: int | None = None,
    render_preview: bool = True,
    save_blend: bool = True,
) -> dict:
    """Build all 252 high-detail ``ND_<id>`` cathedral objects from ``notre_dame_layout.json``."""
    t0 = time.perf_counter()
    if not LAYOUT_PATH.exists():
        raise FileNotFoundError(f"Missing Notre-Dame layout JSON: {LAYOUT_PATH}")

    layout = json.loads(LAYOUT_PATH.read_text(encoding="utf-8"))
    pieces = layout.get("pieces", [])
    if not pieces:
        raise RuntimeError(f"No pieces found in {LAYOUT_PATH}")

    materials, mat_limestone_fresh, polyhaven_metas = build_cathedral_materials()
    scene = bpy.context.scene

    cathedral_objs: list[bpy.types.Object] = []
    bake_targets: list[bpy.types.Object] = []
    max_aabb_expansion = 0.0
    aabb_violations: list[str] = []
    total_tris = 0

    for piece in pieces:
        pid = piece["id"]
        obj_name = f"ND_{pid}"
        bm = build_piece_bmesh(piece)

        # Strip unused material slots per piece while preserving material index assignments
        used_mat_indices = sorted({f.material_index for f in bm.faces})
        idx_remap = {old_i: new_i for new_i, old_i in enumerate(used_mat_indices)}
        for f in bm.faces:
            f.material_index = idx_remap[f.material_index]

        mesh = bpy.data.meshes.new(obj_name)
        bm.to_mesh(mesh)
        bm.free()

        for old_i in used_mat_indices:
            mesh.materials.append(materials[old_i])

        obj = bpy.data.objects.new(obj_name, mesh)
        scene.collection.objects.link(obj)
        apply_three_transform(obj, piece["position"], piece["quaternion"])

        # UV0: Planar [0..1] for stained glass panes, physical meter-scale cubic UVs for stone/lead/wood/bronze
        bx, by, bz = three_size_to_blender(piece["halfExtents"])
        if pid.startswith("transept_rose_"):
            chk_bx, chk_by, chk_bz = by, bx, bz
        else:
            chk_bx, chk_by, chk_bz = bx, by, bz

        if piece["materialType"] == "glass":
            _project_glass_planar_uv0(mesh, chk_bx, chk_by, chk_bz)
            if "UVMap_AO" not in mesh.uv_layers:
                uv1 = mesh.uv_layers.new(name="UVMap_AO")
                uv0 = mesh.uv_layers["UVMap"]
                for li in range(len(uv0.data)):
                    uv1.data[li].uv = uv0.data[li].uv
        else:
            tile_m = 2.4 if piece["materialType"] == "limestone" else 1.5
            _project_real_world_box_uv0(mesh, "UVMap", tile_m)
            bake_targets.append(obj)

        # Verify visual AABB fits within <= 5% of layout halfExtents!
        if len(mesh.vertices) > 0:
            xs = [v.co.x for v in mesh.vertices]
            ys = [v.co.y for v in mesh.vertices]
            zs = [v.co.z for v in mesh.vertices]
            rx = max(abs(min(xs)), abs(max(xs))) / max(chk_bx, 1e-4)
            ry = max(abs(min(ys)), abs(max(ys))) / max(chk_by, 1e-4)
            rz = max(abs(min(zs)), abs(max(zs))) / max(chk_bz, 1e-4)
            piece_exp = max(rx, ry, rz)
            max_aabb_expansion = max(max_aabb_expansion, piece_exp)
            if piece_exp > 1.051:
                aabb_violations.append(f"{obj_name}: {piece_exp:.3f}x")

        total_tris += sum(max(0, len(p.vertices) - 2) for p in mesh.polygons)
        cathedral_objs.append(obj)

    if aabb_violations:
        raise RuntimeError(f"AABB <= 5% expansion violated on: {aabb_violations[:10]}")

    # Bake unified 2048x2048 Cycles GPU AO + Curvature + Vertical Rain/Moss mask on UVMap_AO
    res = int(bake_resolution) if bake_resolution else 2048
    mask_path = BAKE_DIR / "notre_dame_mask.png"
    bake_info = _bake_cathedral_shared_mask(
        bake_targets=bake_targets,
        materials_to_wire=[
            materials[MAT_LIMESTONE],
            materials[MAT_LEAD_ROOF],
            materials[MAT_BRONZE],
            materials[MAT_WALNUT],
        ],
        out_mask_path=mask_path,
        resolution=res,
    )

    preview_png = None
    if render_preview:
        preview_png = _render_cathedral_preview(PREVIEW_DIR / "notre_dame_preview.png")

    blend_path = None
    if save_blend:
        WORK_DIR.mkdir(parents=True, exist_ok=True)
        blend_path = WORK_DIR / "notre_dame_cathedral.blend"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    elapsed = round(time.perf_counter() - t0, 2)
    print(
        f"[notre_dame] Built {len(cathedral_objs)} ND_<id> objects ({total_tris:,d} tris) "
        f"in {elapsed}s | maxAABB={max_aabb_expansion:.4f}x | bake={bake_info['bake_seconds']}s @ {res}px"
    )

    return {
        "id": "notre_dame",
        "zone": "cathedral",
        "objects": cathedral_objs,
        "materials": materials,
        "fresh_stone_material": mat_limestone_fresh,
        "mask_path": mask_path,
        "bake": bake_info,
        "lods": {"triangles": {"LOD0": total_tris}},
        "max_aabb_expansion": round(max_aabb_expansion, 4),
        "piece_count": len(cathedral_objs),
        "polyhaven": {
            "asset_id": ",".join(m["asset_id"] for m in polyhaven_metas),
            "assets": [
                {"asset_id": m["asset_id"], "name": m["name"], "url": m["url"], "license": "CC0"}
                for m in polyhaven_metas
            ],
            "url": polyhaven_metas[0]["url"],
            "license": "CC0",
        },
        "preview_png": preview_png,
        "blend_path": blend_path,
        "manifest_meta": {
            "name": "Cathédrale Notre-Dame de Paris — Full Destructible Gothic PBR",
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
            "cathedralDestructible": True,
            "source": polyhaven_metas[0]["url"],
            "license": "CC0",
        },
    }
