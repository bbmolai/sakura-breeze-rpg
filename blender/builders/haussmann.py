"""Parametric Parisian Haussmann district, 360° horizon skyline ring, and Eiffel Tower impostor builder.

Reads world layout dynamically from ``blender/data/world_layout.json`` (never hand-copies
island/seine/bridge coordinates), constructs 10 seed-driven 6–7 story Haussmann architectural
variants composed into 4 cohesive perimeter street blocks (North, West, East, South) with:
- Ground floor rusticated ashlar stone plinth + arched Parisian shopfronts with recessed dark
  timber frames & warm-lit interior backing glass
- Floors 2–6 cream Lutetian limestone facades, horizontal stone stringcourses, projecting dentil
  top cornice, 18–22 cm recessed windows with stone sills, dark timber frames/mullions, glossy
  glass, and louvered Parisian shutters (persiennes)
- Continuous full-length ornate wrought-iron balconies with stone corbel brackets on Floor 2
  (2e étage) and Floor 5 (5e étage), plus individual Juliet balconies on Floors 3, 4, and 6
- Steep blue-grey standing-seam zinc Mansard roof with sculpted dormer windows aligned to bays
  and clusters of Parisian terracotta chimney pots
- Authentic 45° chamfered corner treatment (pan coupé) with corner balcony bay & crowned mansard
  dormer at block ends and flanking the South Left Bank Pont bridge avenue
- Cycles OPTIX GPU full-scene AO + curvature + architectural weathering stain mask (0–1.2m wall
  rising damp + under-sill vertical rain streaks) on UV1 wired to glTF Occlusion
- LOD0 / LOD1 (~40%) / LOD2 (~12%) + lightweight COL_ static box colliders
- Seamless 360° two-tier distant Paris skyline horizon ring (2048x512 ortho-rendered panorama)
- High-detail procedural Eiffel Tower rendered to 512x1024 alpha-masked silhouette card
"""

from __future__ import annotations

import json
import math
import random
import sys
import time
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

from blender.lib.bake import (
    compute_surface_area_m2,
    wire_gltf_occlusion_mask,
)
from blender.lib.coords import three_to_blender
from blender.lib.gpu_setup import configure_cycles_gpu
from blender.lib.lod import count_mesh_triangles, generate_lods
from blender.lib.polyhaven import (
    CACHE_ROOT,
    fetch_polyhaven_pbr,
    generate_remapped_roughness_variant,
    generate_tinted_albedo_variant,
    hex_to_linear_rgb,
)
from blender.lib.uv import ensure_dual_uvs

WORLD_LAYOUT_PATH = REPO_ROOT / "blender" / "data" / "world_layout.json"
WORK_DIR = REPO_ROOT / "blender" / "work"
PREVIEW_DIR = WORK_DIR / "previews"
BAKE_DIR = WORK_DIR / "bakes"

# Material slot indices (strictly <= 5 shared PBR materials per street block for minimal draw calls!)
MAT_LIMESTONE = 0
MAT_ZINC_ROOF = 1
MAT_WROUGHT_IRON = 2
MAT_TERRACOTTA = 3
MAT_WINDOW_GLASS = 4

# Verified Poly Haven 1K CC0 texture IDs
PH_LIMESTONE_ID = "sandstone_blocks_08"
PH_ZINC_ID = "box_profile_metal_sheet"
PH_IRON_ID = "metal_plate_02"
PH_TERRACOTTA_ID = "brick_wall_09"

WEATHERING_ATTR_NAME = "WeatheringHint"


# ---------------------------------------------------------------------------
# Dynamic Layout Loader (reads blender/data/world_layout.json)
# ---------------------------------------------------------------------------

def load_world_layout(layout_path: Path = WORLD_LAYOUT_PATH) -> dict:
    if not layout_path.exists():
        raise FileNotFoundError(
            f"Missing {layout_path}. Ensure world_layout.json is present before building Haussmann district."
        )
    return json.loads(layout_path.read_text(encoding="utf-8"))


def compute_district_layout(layout: dict) -> dict:
    """Derive exact 4-block perimeter & skyline coordinates dynamically from ``world_layout.json``.

    All returned coordinates are in Three.js (+X East, +Y Up, +Z South) meters so they
    respect the Seine river corridor, Pont bridge opening, quays, trees, and Cathedral plinth.
    """
    seine = layout.get("seine", {})
    bridge = layout.get("bridge", {})
    plinth = layout.get("plinth", {})
    skyline_entries = layout.get("skyline", [])

    nave = plinth.get("naveBounds", {"minX": -13.8, "maxX": 13.8, "minZ": -46.8, "maxZ": 8.6})
    north_quay_z = float(seine.get("northQuayZ", 45.2))
    south_quay_z = float(seine.get("southQuayZ", 73.2))
    water_y = float(seine.get("waterY", -0.68))
    bridge_deck_w = float(bridge.get("deckWidth", 8.9))

    # Map existing procedural skyline_00..16 IDs cleanly to the replacing perimeter blocks
    south_proc_ids = [s["id"] for s in skyline_entries if s["position"][2] > south_quay_z]
    west_proc_ids = [s["id"] for s in skyline_entries if s["position"][0] < -50.0 and s["position"][2] <= south_quay_z]
    east_proc_ids = [s["id"] for s in skyline_entries if s["position"][0] > 50.0 and s["position"][2] <= south_quay_z]
    # Safety fallback in case custom layout has other skyline entries
    covered = set(south_proc_ids) | set(west_proc_ids) | set(east_proc_ids)
    leftover = [s["id"] for s in skyline_entries if s["id"] not in covered]
    if leftover:
        south_proc_ids.extend(leftover)

    block_depth = 15.0

    # 1. North Block: behind Notre-Dame apse & trees (min tree z=-58, map minZ=-64)
    north_front_z = round(float(nave["minZ"]) - 22.2, 2)  # -69.0
    north_back_z = north_front_z - block_depth            # -84.0
    north_x_min, north_x_max = -56.0, 56.0

    # 2. West & East Île de la Cité Blocks: flanking Parvis (|x| > 56 map bound, clearing North Quay z=42.2..45.4)
    side_front_abs_x = 59.5
    side_back_abs_x = side_front_abs_x + block_depth      # 74.5
    side_z_north = -60.0                                  # 9m Parisian cross-street from north block (-69.0)
    side_z_south = round(north_quay_z - 3.7, 2)           # +41.5 (clears upper quay promenade z=42.2..45.4!)

    # 3. South Left Bank Block: opens cleanly onto Pont bridge avenue (x in [-10.5, +10.5]) & clears trees (z<=82) & bounds (z<=88)
    south_front_z = round(south_quay_z + 16.3, 2)         # +89.5
    south_back_z = south_front_z + block_depth            # +104.5
    avenue_half_w = max(10.5, round(bridge_deck_w * 0.5 + 6.0, 2))  # 10.5m -> 21m Parisian avenue!
    south_outer_x = 64.0

    # 4. Distant 360° Horizon Ring radii (inner < seineMesh half-size 140m so ZERO water edge / sea leaks!)
    horizon_inner_r = 136.0
    horizon_outer_r = 178.0

    # 5. Eiffel Tower silhouette card at authentic Paris WSW azimuth
    eiffel_pos_three = [-195.0, -1.0, 135.0]
    eiffel_height_m = 105.0
    point_zero = plinth.get("pointZero", {}).get("position", [0.0, 0.035, 24.0])

    return {
        "water_y": water_y,
        "north_quay_z": north_quay_z,
        "south_quay_z": south_quay_z,
        "point_zero": point_zero,
        "blocks": {
            "skyline_block_north": {
                "name": "Parisian Haussmann Perimeter Block — North (Quai aux Fleurs)",
                "anchor": [0.0, 0.0, (north_front_z + north_back_z) * 0.5],
                "front_z": north_front_z,
                "back_z": north_back_z,
                "x_min": north_x_min,
                "x_max": north_x_max,
                "depth": block_depth,
                "seeds": [101, 102, 103, 104, 105, 106, 107],
                "replacesProceduralIds": [],
            },
            "skyline_block_west": {
                "name": "Parisian Haussmann Perimeter Block — West (Boulevard du Palais)",
                "anchor": [-(side_front_abs_x + side_back_abs_x) * 0.5, 0.0, (side_z_north + side_z_south) * 0.5],
                "front_x": -side_front_abs_x,
                "back_x": -side_back_abs_x,
                "z_min": side_z_north,
                "z_max": side_z_south,
                "depth": block_depth,
                "seeds": [102, 105, 108, 101, 104, 109],
                "replacesProceduralIds": west_proc_ids,
            },
            "skyline_block_east": {
                "name": "Parisian Haussmann Perimeter Block — East (Quai de l'Archevêché)",
                "anchor": [(side_front_abs_x + side_back_abs_x) * 0.5, 0.0, (side_z_north + side_z_south) * 0.5],
                "front_x": side_front_abs_x,
                "back_x": side_back_abs_x,
                "z_min": side_z_north,
                "z_max": side_z_south,
                "depth": block_depth,
                "seeds": [103, 106, 109, 102, 107, 110],
                "replacesProceduralIds": east_proc_ids,
            },
            "skyline_block_south": {
                "name": "Parisian Haussmann Perimeter Block — South Left Bank (Quai de Montebello)",
                "anchor": [0.0, 0.0, (south_front_z + south_back_z) * 0.5],
                "front_z": south_front_z,
                "back_z": south_back_z,
                "depth": block_depth,
                "wings": [
                    {"x_min": -south_outer_x, "x_max": -avenue_half_w, "seeds": [104, 108, 101]},
                    {"x_min": avenue_half_w, "x_max": south_outer_x, "seeds": [105, 109, 106]},
                ],
                "avenue_half_w": avenue_half_w,
                "outer_x": south_outer_x,
                "replacesProceduralIds": south_proc_ids,
            },
        },
        "horizon_ring": {
            "inner_radius": horizon_inner_r,
            "outer_radius": horizon_outer_r,
            "inner_y_bot": -3.5,
            "inner_y_top": 30.5,
            "outer_y_bot": -4.5,
            "outer_y_top": 38.5,
        },
        "eiffel": {
            "position": eiffel_pos_three,
            "height": eiffel_height_m,
            "target": point_zero,
        },
    }


# ---------------------------------------------------------------------------
# Poly Haven 1K CC0 Material Pipeline (5 Shared PBR Materials Max)
# ---------------------------------------------------------------------------

def _downscale_cached_image(src_path: Path, target_size: int) -> Path:
    """Create a clean downscaled PNG (e.g. 512px) from a cached Poly Haven 1K map to stay well under GLB size budgets."""
    out_path = src_path.with_name(f"{src_path.stem}_s{target_size}.png")
    if out_path.exists():
        return out_path
    img = bpy.data.images.load(str(src_path), check_existing=False)
    try:
        img.scale(int(target_size), int(target_size))
        img.filepath_raw = str(out_path)
        img.file_format = "PNG"
        img.save()
    finally:
        bpy.data.images.remove(img)
    return out_path


def _load_packed_image(path: Path, colorspace: str = "sRGB") -> bpy.types.Image:
    img = bpy.data.images.load(str(path), check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except Exception:
        pass
    try:
        img.pack()
    except Exception:
        pass
    return img


def _build_architectural_pbr_material(
    asset_id: str,
    material_name: str,
    tint_hex: str,
    highlight_hex: str | None,
    tint_tag: str,
    metallic: float,
    roughness_range: tuple[float, float],
    normal_strength: float,
    uv_scale: tuple[float, float] = (1.0, 1.0),
    diffuse_size: int | None = None,
    data_size: int | None = None,
    coat_weight: float = 0.0,
) -> tuple[bpy.types.Material, dict]:
    """Fetch Poly Haven 1K CC0 texture, apply subtle Parisian tinting/roughness calibration, and build Principled BSDF."""
    meta = fetch_polyhaven_pbr(asset_id, resolution="1k", cache_root=CACHE_ROOT, update_credits=True)
    maps = meta["maps"]
    cache_dir = Path(meta["cache_dir"])

    tinted_diff = cache_dir / f"{asset_id}_diffuse_{tint_tag}_1k.png"
    diff_path = generate_tinted_albedo_variant(
        maps["diffuse"],
        tinted_diff,
        target_hex=tint_hex,
        contrast=0.62,
        highlight_hex=highlight_hex,
    )

    rmin, rmax = roughness_range
    rough_src = maps.get("rough")
    rough_path = None
    if rough_src is not None:
        remapped_rough = cache_dir / f"{asset_id}_rough_{int(rmin * 100)}_{int(rmax * 100)}_1k.png"
        rough_path = generate_remapped_roughness_variant(rough_src, remapped_rough, rmin, rmax)

    nor_path = maps["nor_gl"]

    if diffuse_size is not None and diffuse_size < 1024:
        diff_path = _downscale_cached_image(diff_path, diffuse_size)
    if data_size is not None and data_size < 1024:
        nor_path = _downscale_cached_image(nor_path, data_size)
        if rough_path is not None:
            rough_path = _downscale_cached_image(rough_path, data_size)

    mat = bpy.data.materials.new(name=material_name)
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    out_node.location = (620, 0)

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (260, 0)
    bsdf.inputs["Metallic"].default_value = float(metallic)
    if "Coat Weight" in bsdf.inputs and coat_weight > 0.0:
        bsdf.inputs["Coat Weight"].default_value = float(coat_weight)
        bsdf.inputs["Coat Roughness"].default_value = 0.30
    nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])

    uv_node = nt.nodes.new("ShaderNodeUVMap")
    uv_node.uv_map = "UVMap"
    uv_node.location = (-900, 0)

    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.location = (-680, 0)
    mapping.inputs["Scale"].default_value = (float(uv_scale[0]), float(uv_scale[1]), 1.0)
    nt.links.new(uv_node.outputs["UV"], mapping.inputs["Vector"])

    def _tex(p: Path, cs: str, loc: tuple[int, int]) -> bpy.types.ShaderNodeTexImage:
        n = nt.nodes.new("ShaderNodeTexImage")
        n.location = loc
        n.image = _load_packed_image(p, colorspace=cs)
        nt.links.new(mapping.outputs["Vector"], n.inputs["Vector"])
        return n

    t_diff = _tex(diff_path, "sRGB", (-360, 260))
    nt.links.new(t_diff.outputs["Color"], bsdf.inputs["Base Color"])

    if rough_path is not None:
        t_rough = _tex(rough_path, "Non-Color", (-360, -20))
        nt.links.new(t_rough.outputs["Color"], bsdf.inputs["Roughness"])
    else:
        bsdf.inputs["Roughness"].default_value = (rmin + rmax) * 0.5

    t_nor = _tex(nor_path, "Non-Color", (-360, -320))
    norm_node = nt.nodes.new("ShaderNodeNormalMap")
    norm_node.location = (-60, -320)
    norm_node.space = "TANGENT"
    norm_node.uv_map = "UVMap"
    norm_node.inputs["Strength"].default_value = float(normal_strength)
    nt.links.new(t_nor.outputs["Color"], norm_node.inputs["Color"])
    nt.links.new(norm_node.outputs["Normal"], bsdf.inputs["Normal"])

    return mat, meta


def _create_window_glass_material(name: str = "Haussmann_WindowGlass") -> bpy.types.Material:
    """Deep reflective Parisian window glass with subtle restrained warm interior depth (0 texture overhead)."""
    mat = bpy.data.materials.new(name=name)
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Base Color"].default_value = (0.022, 0.032, 0.048, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.25
    bsdf.inputs["Roughness"].default_value = 0.08
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.88
    if "Coat Weight" in bsdf.inputs:
        bsdf.inputs["Coat Weight"].default_value = 0.70
        bsdf.inputs["Coat Roughness"].default_value = 0.06
    if "Emission Color" in bsdf.inputs:
        r, g, b = hex_to_linear_rgb("#d48a3e")
        bsdf.inputs["Emission Color"].default_value = (r, g, b, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 0.055
    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
    return mat


def _create_block_material_set(block_tag: str) -> tuple[list[bpy.types.Material], list[dict]]:
    """Build 5 shared PBR materials for a Haussmann block (1K hero limestone diffuse + lean derived data maps for <= 3.5MB GLBs)."""
    limestone_mat, meta_stone = _build_architectural_pbr_material(
        asset_id=PH_LIMESTONE_ID,
        material_name=f"{block_tag}_Limestone",
        tint_hex="#e6d9c2",
        highlight_hex="#f3ecde",
        tint_tag="lutetian_cream",
        metallic=0.02,
        roughness_range=(0.70, 0.88),
        normal_strength=0.68,
        uv_scale=(1.0, 1.0),  # UV0 is scaled at 3.0m physical tile matching sandstone_blocks_08 3m x 3m!
        diffuse_size=1024,
        data_size=512,        # 512px normal/rough avoids ORM auto-merge with 1024px AO mask & saves 1.5MB/block!
    )
    zinc_mat, meta_zinc = _build_architectural_pbr_material(
        asset_id=PH_ZINC_ID,
        material_name=f"{block_tag}_ZincRoof",
        tint_hex="#54677b",
        highlight_hex="#7f93a8",
        tint_tag="paris_zinc_bluegrey",
        metallic=0.56,
        roughness_range=(0.35, 0.56),
        normal_strength=0.72,
        uv_scale=(1.5, 1.5),
        diffuse_size=512,
        data_size=256,
        coat_weight=0.08,
    )
    iron_mat, meta_iron = _build_architectural_pbr_material(
        asset_id=PH_IRON_ID,
        material_name=f"{block_tag}_WroughtIron",
        tint_hex="#23282e",
        highlight_hex="#4b5560",
        tint_tag="paris_wrought_iron",
        metallic=0.50,
        roughness_range=(0.34, 0.56),
        normal_strength=0.52,
        uv_scale=(2.2, 2.2),
        diffuse_size=512,
        data_size=256,
    )
    terra_mat, meta_terra = _build_architectural_pbr_material(
        asset_id=PH_TERRACOTTA_ID,
        material_name=f"{block_tag}_Terracotta",
        tint_hex="#b96a4a",
        highlight_hex="#d69170",
        tint_tag="paris_terracotta",
        metallic=0.0,
        roughness_range=(0.68, 0.88),
        normal_strength=0.62,
        uv_scale=(1.8, 1.8),
        diffuse_size=512,
        data_size=256,
    )
    glass_mat = _create_window_glass_material(f"{block_tag}_WindowGlass")

    mats = [limestone_mat, zinc_mat, iron_mat, terra_mat, glass_mat]
    metas = [meta_stone, meta_zinc, meta_iron, meta_terra]
    return mats, metas


# ---------------------------------------------------------------------------
# Pure-BMesh Architectural Geometry Helpers (with WeatheringHint attribute)
# ---------------------------------------------------------------------------

class FacadeFrame:
    """Local orthonormal right-handed frame for building facade segments at ANY angle (including 45° pan coupé).

    Coordinates ``(u, d, z)`` map to Blender world/local ``origin + u * right + d * outward + z * (0,0,1)``.
    Positive ``d`` projects OUTWARD from the facade plane; negative ``d`` recesses INWARD into the building.
    """

    def __init__(self, origin: Vector, right: Vector, outward: Vector):
        self.origin = origin.copy()
        self.right = right.normalized()
        self.outward = outward.normalized()
        self.up = Vector((0.0, 0.0, 1.0))

    def pt(self, u: float, d: float, z: float) -> Vector:
        return self.origin + self.right * u + self.outward * d + self.up * z


def _get_weather_layer(bm: bmesh.types.BMesh):
    layer = bm.verts.layers.float.get(WEATHERING_ATTR_NAME)
    if layer is None:
        layer = bm.verts.layers.float.new(WEATHERING_ATTR_NAME)
    return layer


def _add_quad(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    p2: Vector,
    p3: Vector,
    mat_idx: int,
    smooth: bool = False,
    w_vals: tuple[float, float, float, float] | None = None,
) -> bmesh.types.BMFace | None:
    v0 = bm.verts.new(p0)
    v1 = bm.verts.new(p1)
    v2 = bm.verts.new(p2)
    v3 = bm.verts.new(p3)
    if w_vals is not None:
        wl = _get_weather_layer(bm)
        v0[wl] = float(w_vals[0])
        v1[wl] = float(w_vals[1])
        v2[wl] = float(w_vals[2])
        v3[wl] = float(w_vals[3])
    try:
        f = bm.faces.new((v0, v1, v2, v3))
        f.material_index = mat_idx
        f.smooth = smooth
        return f
    except ValueError:
        return None


def _add_box_in_frame(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u0: float,
    u1: float,
    d0: float,
    d1: float,
    z0: float,
    z1: float,
    mat_idx: int,
    skip_back: bool = False,
    skip_bottom: bool = False,
    skip_top: bool = False,
    weather_bot: float = 0.0,
    weather_top: float = 0.0,
) -> None:
    """Create a clean outward-oriented architectural stone/iron/timber prism in ``frame`` coordinates."""
    if u1 <= u0 + 1e-5 or d1 <= d0 + 1e-5 or z1 <= z0 + 1e-5:
        return
    # 8 corners: front face is d1 (outward normal = +outward), back is d0
    # Orientation check: right x up == +outward when looking at facade from outside?
    # Let's check: right x outward -> if right=(1,0,0), outward=(0,-1,0), then right x up = (1,0,0)x(0,0,1) = (0,-1,0) = +outward!
    # Wait: verify cross(right, up) vs outward dynamically!
    flip = frame.right.cross(frame.up).dot(frame.outward) < 0.0

    wl = _get_weather_layer(bm)
    pts = [
        frame.pt(u0, d0, z0),  # 0: back-bot-L
        frame.pt(u1, d0, z0),  # 1: back-bot-R
        frame.pt(u1, d0, z1),  # 2: back-top-R
        frame.pt(u0, d0, z1),  # 3: back-top-L
        frame.pt(u0, d1, z0),  # 4: front-bot-L
        frame.pt(u1, d1, z0),  # 5: front-bot-R
        frame.pt(u1, d1, z1),  # 6: front-top-R
        frame.pt(u0, d1, z1),  # 7: front-top-L
    ]
    verts = [bm.verts.new(p) for p in pts]
    if weather_bot > 0.0 or weather_top > 0.0:
        for i in (0, 1, 4, 5):
            verts[i][wl] = float(weather_bot)
        for i in (2, 3, 6, 7):
            verts[i][wl] = float(weather_top)

    face_defs = [
        (4, 5, 6, 7),  # front (+d)
        (5, 1, 2, 6),  # right (+u)
        (0, 4, 7, 3),  # left (-u)
    ]
    if not skip_back:
        face_defs.append((1, 0, 3, 2))  # back (-d)
    if not skip_top:
        face_defs.append((7, 6, 2, 3))  # top (+z)
    if not skip_bottom:
        face_defs.append((0, 1, 5, 4))  # bottom (-z)

    for idx_tup in face_defs:
        ordered = tuple(reversed(idx_tup)) if flip else idx_tup
        try:
            f = bm.faces.new(tuple(verts[i] for i in ordered))
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass


def _add_prism_between(
    bm: bmesh.types.BMesh,
    p0: Vector,
    p1: Vector,
    w_right: Vector,
    w_out: Vector,
    half_w: float,
    half_d: float,
    mat_idx: int,
) -> None:
    """Create a lean 2-quad V-profile wrought-iron / zinc standing-seam bar (4 tris, sharp from all angles)."""
    axis = p1 - p0
    if axis.length < 1e-4:
        return
    t = axis.normalized()
    side = w_out.cross(t)
    if side.length < 1e-4:
        side = w_right
    else:
        side.normalize()
    out = t.cross(side).normalized()
    # 2 outward-angled quads forming a crisp V-ridge (4 tris vs 12-tri box -> 67% smaller GLB mesh!)
    offs = [(-half_w, -half_d * 0.6), (0.0, half_d * 1.1), (half_w, -half_d * 0.6)]
    r0 = [bm.verts.new(p0 + side * ox + out * oy) for ox, oy in offs]
    r1 = [bm.verts.new(p1 + side * ox + out * oy) for ox, oy in offs]
    for i in range(2):
        try:
            f = bm.faces.new((r0[i], r0[i + 1], r1[i + 1], r1[i]))
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass


def _add_cylinder_z(
    bm: bmesh.types.BMesh,
    center_xy: Vector,
    z0: float,
    z1: float,
    r0: float,
    r1: float,
    segs: int,
    mat_idx: int,
    smooth: bool = True,
    cap_top: bool = True,
) -> None:
    ring0 = [
        bm.verts.new(Vector((center_xy.x + math.cos(2 * math.pi * i / segs) * r0,
                             center_xy.y + math.sin(2 * math.pi * i / segs) * r0, z0)))
        for i in range(segs)
    ]
    ring1 = [
        bm.verts.new(Vector((center_xy.x + math.cos(2 * math.pi * i / segs) * r1,
                             center_xy.y + math.sin(2 * math.pi * i / segs) * r1, z1)))
        for i in range(segs)
    ]
    for i in range(segs):
        j = (i + 1) % segs
        try:
            f = bm.faces.new((ring0[i], ring0[j], ring1[j], ring1[i]))
            f.material_index = mat_idx
            f.smooth = smooth
        except ValueError:
            pass
    if cap_top:
        try:
            f = bm.faces.new(ring1)
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass


# ---------------------------------------------------------------------------
# Parametric Haussmann Facade Component Builders
# ---------------------------------------------------------------------------

def _add_wrought_iron_railing(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u0: float,
    u1: float,
    d_rail: float,
    z_base: float,
    height: float,
    motif: str = "diamond",
    add_side_returns: bool = True,
    d_wall: float = 0.0,
) -> None:
    """Build ornate Parisian cast-iron balcony railing (handrail, friezes, balusters & geometric motif)."""
    span = u1 - u0
    if span < 0.35:
        return
    z_top = z_base + height
    z_bot_bar = z_base + 0.08
    z_frieze_lo = z_base + 0.17
    z_frieze_hi = z_top - 0.14

    # Top molded handrail + bottom rail + upper frieze rail (lean visible faces only)
    _add_box_in_frame(bm, frame, u0 - 0.02, u1 + 0.02, d_rail - 0.030, d_rail + 0.030, z_top - 0.04, z_top + 0.015, MAT_WROUGHT_IRON, skip_back=True, skip_bottom=True)
    _add_box_in_frame(bm, frame, u0, u1, d_rail - 0.020, d_rail + 0.020, z_bot_bar - 0.02, z_bot_bar + 0.02, MAT_WROUGHT_IRON, skip_back=True, skip_bottom=True)
    _add_box_in_frame(bm, frame, u0, u1, d_rail - 0.016, d_rail + 0.016, z_frieze_hi - 0.014, z_frieze_hi + 0.014, MAT_WROUGHT_IRON, skip_back=True, skip_bottom=True, skip_top=True)

    # Side returns back into limestone facade
    if add_side_returns and d_rail > d_wall + 0.06:
        for u_end in (u0 + 0.018, u1 - 0.018):
            _add_box_in_frame(bm, frame, u_end - 0.016, u_end + 0.016, d_wall, d_rail, z_top - 0.035, z_top + 0.01, MAT_WROUGHT_IRON, skip_back=True, skip_bottom=True)

    # Vertical balusters spaced ~0.62m apart using 2-quad V-bars (4 tris each!)
    n_bal = max(2, int(round(span / 0.62)))
    step = span / n_bal
    for i in range(n_bal + 1):
        ub = u0 + i * step
        _add_prism_between(
            bm,
            frame.pt(ub, d_rail, z_bot_bar),
            frame.pt(ub, d_rail, z_top - 0.03),
            frame.right,
            frame.outward,
            0.015,
            0.014,
            MAT_WROUGHT_IRON,
        )

    # Parisian decorative cast-iron X-scroll / diamond panels (every ~2.0m along continuous balcony, 1 centered on Juliet)
    n_panels = max(1, int(round(span / 2.1)))
    p_step = span / n_panels
    z_mid = (z_frieze_lo + z_frieze_hi) * 0.5
    hz = (z_frieze_hi - z_frieze_lo) * 0.44
    for pi in range(n_panels):
        uc = u0 + (pi + 0.5) * p_step
        hu = min(p_step * 0.28, 0.28)
        p_tl = frame.pt(uc - hu, d_rail, z_mid + hz)
        p_tr = frame.pt(uc + hu, d_rail, z_mid + hz)
        p_bl = frame.pt(uc - hu, d_rail, z_mid - hz)
        p_br = frame.pt(uc + hu, d_rail, z_mid - hz)
        _add_prism_between(bm, p_tl, p_br, frame.right, frame.outward, 0.012, 0.011, MAT_WROUGHT_IRON)
        _add_prism_between(bm, p_tr, p_bl, frame.right, frame.outward, 0.012, 0.011, MAT_WROUGHT_IRON)


def _add_arched_shopfront_bay(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u_bay0: float,
    u_bay1: float,
    z0: float,
    z1: float,
    recess_d: float = 0.24,
) -> None:
    """Build a ground-floor Parisian rusticated stone bay with tall semicircular arched shopfront window."""
    bay_w = u_bay1 - u_bay0
    uc = (u_bay0 + u_bay1) * 0.5
    open_w = min(bay_w * 0.68, bay_w - 0.68)
    open_w = max(1.15, open_w)
    r_arch = open_w * 0.5
    u_o0 = uc - r_arch
    u_o1 = uc + r_arch

    z_plinth_top = z0 + 0.52
    z_sill = z0 + 0.44
    z_crown = z1 - 0.42
    z_spring = max(z_sill + 1.45, z_crown - r_arch)
    # Clamp arch radius if bay is narrow/tall
    r_arch_eff = min(r_arch, z_crown - z_spring)
    z_spring = z_crown - r_arch_eff

    # 1. Left & right rusticated stone piers with real horizontal beveled ashlar grooves (refends)
    n_courses = 6
    course_h = (z1 - z_plinth_top) / n_courses
    groove_h = 0.042
    groove_d = 0.035

    # Ground water-table plinth left & right of opening + stall riser beneath shop window
    _add_box_in_frame(bm, frame, u_bay0, u_o0, -recess_d, 0.10, z0, z_plinth_top, MAT_LIMESTONE, skip_back=True)
    _add_box_in_frame(bm, frame, u_o1, u_bay1, -recess_d, 0.10, z0, z_plinth_top, MAT_LIMESTONE, skip_back=True)
    _add_box_in_frame(bm, frame, u_o0, u_o1, -recess_d, 0.06, z0, z_sill, MAT_LIMESTONE, skip_back=True)
    # Beveled shopfront stone sill
    _add_box_in_frame(bm, frame, u_o0 - 0.05, u_o1 + 0.05, -recess_d, 0.11, z_sill - 0.04, z_sill + 0.04, MAT_LIMESTONE, skip_back=True)

    # Continuous recessed ground-floor limestone piers + 4 raised rustication stone courses
    _add_box_in_frame(bm, frame, u_bay0, u_o0, -recess_d, 0.0, z_plinth_top, z1, MAT_LIMESTONE, skip_back=True)
    _add_box_in_frame(bm, frame, u_o1, u_bay1, -recess_d, 0.0, z_plinth_top, z1, MAT_LIMESTONE, skip_back=True)
    n_courses = 4
    course_h = (z1 - z_plinth_top) / n_courses
    for ci in range(n_courses):
        cz0 = z_plinth_top + ci * course_h
        cz1 = cz0 + course_h
        _add_box_in_frame(bm, frame, u_bay0, u_o0, 0.0, groove_d, cz0 + groove_h, cz1, MAT_LIMESTONE, skip_back=True)
        _add_box_in_frame(bm, frame, u_o1, u_bay1, 0.0, groove_d, cz0 + groove_h, cz1, MAT_LIMESTONE, skip_back=True)

    # 2. True semicircular stone arch spandrels + soffit reveals (6 clean segments)
    n_arch = 6
    flip = frame.right.cross(frame.up).dot(frame.outward) < 0.0
    arch_pts_u_z = []
    for k in range(n_arch + 1):
        ang = math.pi * (1.0 - k / n_arch)  # pi (left) -> 0 (right)
        au = uc + math.cos(ang) * r_arch
        az = z_spring + math.sin(ang) * r_arch_eff
        arch_pts_u_z.append((au, az))

    for k in range(n_arch):
        au0, az0 = arch_pts_u_z[k]
        au1, az1 = arch_pts_u_z[k + 1]
        # Top boundary at z1 above this segment
        # Front spandrel face (d = groove_d)
        p_a0 = frame.pt(au0, groove_d, az0)
        p_a1 = frame.pt(au1, groove_d, az1)
        p_t1 = frame.pt(au1, groove_d, z1)
        p_t0 = frame.pt(au0, groove_d, z1)
        quad = (p_a0, p_a1, p_t1, p_t0) if not flip else (p_t0, p_t1, p_a1, p_a0)
        _add_quad(bm, *quad, MAT_LIMESTONE)

        # Arch intrados soffit reveal receding -recess_d deep!
        p_i0 = frame.pt(au0, -recess_d, az0)
        p_i1 = frame.pt(au1, -recess_d, az1)
        sof = (p_a0, p_i0, p_i1, p_a1) if not flip else (p_a1, p_i1, p_i0, p_a0)
        _add_quad(bm, *sof, MAT_LIMESTONE)

        # Raised beveled archivolt stone trim along the arch rim
        ang_mid = math.pi * (1.0 - (k + 0.5) / n_arch)
        n_u = math.cos(ang_mid)
        n_z = math.sin(ang_mid)
        rim_t = 0.085
        r_a0 = frame.pt(au0, groove_d + 0.045, az0)
        r_a1 = frame.pt(au1, groove_d + 0.045, az1)
        r_o1 = frame.pt(au1 + n_u * rim_t, groove_d + 0.045, min(z1 - 0.02, az1 + n_z * rim_t))
        r_o0 = frame.pt(au0 + n_u * rim_t, groove_d + 0.045, min(z1 - 0.02, az0 + n_z * rim_t))
        rq = (r_a0, r_a1, r_o1, r_o0) if not flip else (r_o0, r_o1, r_a1, r_a0)
        _add_quad(bm, *rq, MAT_LIMESTONE)

    # Sculpted projecting Parisian stone keystone (clé de voûte) at arch crown
    _add_box_in_frame(
        bm, frame, uc - 0.14, uc + 0.14, groove_d, groove_d + 0.11, z_crown - 0.08, min(z1 - 0.03, z_crown + 0.24),
        MAT_LIMESTONE, skip_back=True,
    )

    # 3. Recessed dark-timber Parisian shopfront frame (devanture) + mullions + warm-lit glass backing
    d_glass = -recess_d + 0.02
    d_frame_f = -recess_d + 0.09
    z_transom = z_spring - 0.04

    # Warm-lit glazed backing panel covering rectangular lower display + arched fanlight
    g0 = frame.pt(u_o0 + 0.02, d_glass, z_sill + 0.02)
    g1 = frame.pt(u_o1 - 0.02, d_glass, z_sill + 0.02)
    g2 = frame.pt(u_o1 - 0.02, d_glass, z_crown + 0.02)
    g3 = frame.pt(u_o0 + 0.02, d_glass, z_crown + 0.02)
    gq = (g0, g1, g2, g3) if not flip else (g3, g2, g1, g0)
    _add_quad(bm, *gq, MAT_WINDOW_GLASS)

    # Dark timber outer jamb pilasters, transom bar, lower base rail & 2 vertical mullions
    _add_box_in_frame(bm, frame, u_o0, u_o0 + 0.09, d_glass, d_frame_f, z_sill, z_spring + 0.05, MAT_WROUGHT_IRON, skip_back=True)
    _add_box_in_frame(bm, frame, u_o1 - 0.09, u_o1, d_glass, d_frame_f, z_sill, z_spring + 0.05, MAT_WROUGHT_IRON, skip_back=True)
    _add_box_in_frame(bm, frame, u_o0, u_o1, d_glass, d_frame_f + 0.02, z_transom - 0.05, z_transom + 0.05, MAT_WROUGHT_IRON, skip_back=True)
    _add_box_in_frame(bm, frame, u_o0, u_o1, d_glass, d_frame_f, z_sill, z_sill + 0.14, MAT_WROUGHT_IRON, skip_back=True)
    # 2 vertical shopfront muntins + radial fanlight spoke
    for frac in (0.33, 0.67):
        um = u_o0 + open_w * frac
        _add_box_in_frame(bm, frame, um - 0.032, um + 0.032, d_glass, d_frame_f - 0.01, z_sill + 0.12, z_transom, MAT_WROUGHT_IRON, skip_back=True)
    _add_box_in_frame(bm, frame, uc - 0.028, uc + 0.028, d_glass, d_frame_f - 0.01, z_transom, z_crown, MAT_WROUGHT_IRON, skip_back=True)


def _add_upper_window_bay(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u_bay0: float,
    u_bay1: float,
    z_floor: float,
    z_ceil: float,
    recess_d: float = 0.20,
    has_continuous_balcony: bool = False,
    has_shutters: bool = True,
    balcony_motif: str = "diamond",
    is_noble_floor: bool = False,
) -> None:
    """Build an upper Haussmann limestone floor bay with 18–22 cm recessed French window,
    under-sill rain-streak weathering hint band, stone sill, timber mullions, glass,
    optional louvered Parisian shutters (persiennes), and Juliet balcony.
    """
    bay_w = u_bay1 - u_bay0
    uc = (u_bay0 + u_bay1) * 0.5
    story_h = z_ceil - z_floor

    win_w = min(max(1.02, bay_w * 0.42), 1.32)
    u_w0 = uc - win_w * 0.5
    u_w1 = uc + win_w * 0.5

    # French windows descend lower on continuous balcony floors (tall porte-fenêtre)
    z_sill = z_floor + (0.14 if has_continuous_balcony else 0.44)
    z_lintel = z_ceil - (0.34 if is_noble_floor else 0.36)
    z_lintel = max(z_sill + 1.35, z_lintel)

    # 1. Left & right limestone masonry piers framing the 20 cm recessed window opening
    _add_box_in_frame(bm, frame, u_bay0, u_w0, -recess_d, 0.0, z_floor, z_ceil, MAT_LIMESTONE, skip_back=True)
    _add_box_in_frame(bm, frame, u_w1, u_bay1, -recess_d, 0.0, z_floor, z_ceil, MAT_LIMESTONE, skip_back=True)

    # 2. Spandrel lintel wall above window
    _add_box_in_frame(bm, frame, u_w0, u_w1, -recess_d, 0.0, z_lintel, z_ceil, MAT_LIMESTONE, skip_back=True)

    # 3. Spandrel wall beneath window sill — tagged with WeatheringHint=1.0 at sill underside -> 0.0 at floor!
    if z_sill > z_floor + 0.02:
        _add_box_in_frame(
            bm, frame, u_w0, u_w1, -recess_d, 0.0, z_floor, z_sill, MAT_LIMESTONE,
            skip_back=True, weather_bot=0.05, weather_top=1.0,
        )

    # 4. Sculpted protruding stone window sill (窗台)
    if not has_continuous_balcony:
        _add_box_in_frame(
            bm, frame, u_w0 - 0.12, u_w1 + 0.12, -recess_d, 0.14, z_sill - 0.09, z_sill + 0.04,
            MAT_LIMESTONE, skip_back=True, weather_bot=0.95, weather_top=0.15,
        )

    # 5. Carved stone window architrave / lintel hood molding
    hood_proj = 0.14 if is_noble_floor else 0.09
    _add_box_in_frame(
        bm, frame, u_w0 - 0.11, u_w1 + 0.11, 0.0, hood_proj, z_lintel + 0.02, z_lintel + (0.19 if is_noble_floor else 0.13),
        MAT_LIMESTONE, skip_back=True,
    )

    # 6. Recessed Glossy Glass Pane + Dark Timber French Casement Frame & Mullions (20 cm deep!)
    d_glass = -recess_d + 0.02
    d_frame = -recess_d + 0.075
    flip = frame.right.cross(frame.up).dot(frame.outward) < 0.0
    gp = [
        frame.pt(u_w0 + 0.02, d_glass, z_sill + 0.02),
        frame.pt(u_w1 - 0.02, d_glass, z_sill + 0.02),
        frame.pt(u_w1 - 0.02, d_glass, z_lintel - 0.02),
        frame.pt(u_w0 + 0.02, d_glass, z_lintel - 0.02),
    ]
    _add_quad(bm, *(gp if not flip else list(reversed(gp))), MAT_WINDOW_GLASS)

    # Outer timber window frame + central casement stile + horizontal transom muntin (lean hidden-face culling)
    ft = 0.055
    _add_box_in_frame(bm, frame, u_w0, u_w0 + ft, d_glass, d_frame, z_sill, z_lintel, MAT_WROUGHT_IRON, skip_back=True, skip_top=True, skip_bottom=True)
    _add_box_in_frame(bm, frame, u_w1 - ft, u_w1, d_glass, d_frame, z_sill, z_lintel, MAT_WROUGHT_IRON, skip_back=True, skip_top=True, skip_bottom=True)
    _add_box_in_frame(bm, frame, u_w0, u_w1, d_glass, d_frame, z_lintel - ft, z_lintel, MAT_WROUGHT_IRON, skip_back=True, skip_top=True)
    _add_box_in_frame(bm, frame, uc - 0.030, uc + 0.030, d_glass, d_frame + 0.01, z_sill, z_lintel, MAT_WROUGHT_IRON, skip_back=True, skip_top=True, skip_bottom=True)
    zm = z_sill + (z_lintel - z_sill) * 0.68
    _add_box_in_frame(bm, frame, u_w0 + ft, u_w1 - ft, d_glass, d_frame - 0.008, zm - 0.022, zm + 0.022, MAT_WROUGHT_IRON, skip_back=True)

    # 7. Folded Louvered Parisian Shutters (百叶 / persiennes) flanking the window jambs
    shutter_w = min(0.42, (bay_w - win_w) * 0.40)
    if has_shutters and shutter_w >= 0.24:
        for side_sign in (-1, 1):
            if side_sign < 0:
                su0, su1 = u_w0 - shutter_w - 0.03, u_w0 - 0.03
            else:
                su0, su1 = u_w1 + 0.03, u_w1 + shutter_w + 0.03
            _add_box_in_frame(bm, frame, su0, su1, 0.0, 0.044, z_sill + 0.03, z_lintel - 0.02, MAT_ZINC_ROOF, skip_back=True)
            # 2 crisp horizontal louver transom bars dividing each persienne leaf
            for frac in (0.34, 0.68):
                sz = z_sill + (z_lintel - z_sill) * frac
                _add_box_in_frame(bm, frame, su0 + 0.02, su1 - 0.02, 0.042, 0.064, sz - 0.032, sz + 0.032, MAT_ZINC_ROOF, skip_back=True)

    # 8. Individual French-Window Juliet Balcony (窗前小阳台) on non-continuous floors
    if not has_continuous_balcony:
        _add_wrought_iron_railing(
            bm,
            frame,
            u0=u_w0 - 0.06,
            u1=u_w1 + 0.06,
            d_rail=0.16,
            z_base=z_sill + 0.02,
            height=0.88,
            motif=balcony_motif,
            add_side_returns=True,
            d_wall=0.0,
        )


def _add_continuous_balcony(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u0: float,
    u1: float,
    z_deck: float,
    proj: float,
    bay_centers: list[float],
    motif: str = "diamond",
    add_end_returns: bool = True,
) -> None:
    """Build a full-length Haussmann Floor 2 or Floor 5 stone balcony slab, carved corbel brackets, & cast-iron railing."""
    # Molded projecting stone slab with lower drip fillet
    _add_box_in_frame(bm, frame, u0, u1, 0.0, proj, z_deck - 0.14, z_deck + 0.04, MAT_LIMESTONE, skip_back=True, weather_bot=0.85, weather_top=0.10)
    _add_box_in_frame(bm, frame, u0, u1, 0.0, proj * 0.72, z_deck - 0.24, z_deck - 0.14, MAT_LIMESTONE, skip_back=True, weather_bot=0.70, weather_top=0.85)

    # Carved stepped stone corbel brackets (consoles) supporting the balcony between bays (2-step lean profile!)
    corbel_us = [u0 + 0.26, u1 - 0.26]
    for i in range(len(bay_centers) - 1):
        corbel_us.append((bay_centers[i] + bay_centers[i + 1]) * 0.5)
    for uc in corbel_us:
        if uc < u0 + 0.12 or uc > u1 - 0.12:
            continue
        _add_box_in_frame(bm, frame, uc - 0.11, uc + 0.11, 0.0, proj * 0.84, z_deck - 0.38, z_deck - 0.14, MAT_LIMESTONE, skip_back=True, skip_top=True)
        _add_box_in_frame(bm, frame, uc - 0.08, uc + 0.08, 0.0, proj * 0.44, z_deck - 0.60, z_deck - 0.38, MAT_LIMESTONE, skip_back=True, skip_top=True)

    # Full-length ornate wrought-iron balustrade
    _add_wrought_iron_railing(
        bm,
        frame,
        u0=u0 + 0.04,
        u1=u1 - 0.04,
        d_rail=proj - 0.06,
        z_base=z_deck + 0.04,
        height=0.94,
        motif=motif,
        add_side_returns=add_end_returns,
        d_wall=0.0,
    )


def _add_dentil_cornice(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u0: float,
    u1: float,
    z_top: float,
    proj: float = 0.46,
) -> None:
    """Build a sculpted Parisian Haussmann top cornice with repeating stone dentil blocks (齿饰)."""
    _add_box_in_frame(bm, frame, u0, u1, 0.0, proj * 0.56, z_top - 0.36, z_top - 0.16, MAT_LIMESTONE, skip_back=True, skip_top=True)
    _add_box_in_frame(bm, frame, u0, u1, 0.0, proj, z_top - 0.16, z_top + 0.04, MAT_LIMESTONE, skip_back=True, weather_bot=0.90, weather_top=0.10)

    # Crisp stone dentil teeth along underside of crown
    span = u1 - u0
    n_dentils = max(3, int(span / 0.80))
    step = span / n_dentils
    for i in range(n_dentils):
        ud = u0 + (i + 0.5) * step
        _add_box_in_frame(
            bm, frame, ud - 0.12, ud + 0.12, proj * 0.48, proj * 0.86, z_top - 0.30, z_top - 0.16,
            MAT_LIMESTONE, skip_back=True, skip_top=True,
        )


def _add_mansard_dormer(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    uc: float,
    z_eave: float,
    mansard_h: float,
    mansard_inset: float,
    style: str = "arched",
    is_corner_crown: bool = False,
) -> None:
    """Build a sculpted Parisian dormer window (老虎窗 / lucarne) projecting from the steep zinc Mansard roof."""
    dw = 1.48 if is_corner_crown else 1.18
    dh = 2.05 if is_corner_crown else 1.72
    u0, u1 = uc - dw * 0.5, uc + dw * 0.5
    z0 = z_eave + 0.18
    z1 = z0 + dh
    # Front face sits slightly back from cornice edge, cheeks penetrate solidly back into the Mansard roof
    d_front = 0.04 if is_corner_crown else -0.10
    d_back = -(mansard_inset + 0.45)

    # Cream limestone dormer surround (cheeks, sill, lintel) + recessed 18cm window
    cheek = 0.16
    _add_box_in_frame(bm, frame, u0, u0 + cheek, d_back, d_front, z0, z1, MAT_LIMESTONE)
    _add_box_in_frame(bm, frame, u1 - cheek, u1, d_back, d_front, z0, z1, MAT_LIMESTONE)
    _add_box_in_frame(bm, frame, u0 - 0.06, u1 + 0.06, d_back, d_front + 0.09, z0 - 0.06, z0 + 0.12, MAT_LIMESTONE)
    _add_box_in_frame(bm, frame, u0 - 0.06, u1 + 0.06, d_back, d_front + 0.08, z1 - 0.12, z1 + 0.06, MAT_LIMESTONE)

    # Recessed glass + timber casement mullions inside dormer
    d_gl = d_front - 0.18
    d_fr = d_front - 0.12
    flip = frame.right.cross(frame.up).dot(frame.outward) < 0.0
    gp = [
        frame.pt(u0 + cheek, d_gl, z0 + 0.10),
        frame.pt(u1 - cheek, d_gl, z0 + 0.10),
        frame.pt(u1 - cheek, d_gl, z1 - 0.10),
        frame.pt(u0 + cheek, d_gl, z1 - 0.10),
    ]
    _add_quad(bm, *(gp if not flip else list(reversed(gp))), MAT_WINDOW_GLASS)
    _add_box_in_frame(bm, frame, uc - 0.025, uc + 0.025, d_gl, d_fr, z0 + 0.10, z1 - 0.10, MAT_WROUGHT_IRON, skip_back=True)
    zm = (z0 + z1) * 0.52
    _add_box_in_frame(bm, frame, u0 + cheek, u1 - cheek, d_gl, d_fr, zm - 0.022, zm + 0.022, MAT_WROUGHT_IRON, skip_back=True)
    # Small wrought-iron dormer guard bar
    _add_box_in_frame(bm, frame, u0 + cheek, u1 - cheek, d_front - 0.02, d_front + 0.04, z0 + 0.42, z0 + 0.46, MAT_WROUGHT_IRON)

    # Sculpted pediment cap (arched/curved vs triangular) + blue-grey zinc dormer hood roof
    ped_h = 0.56 if is_corner_crown else 0.42
    if style == "arched" or is_corner_crown:
        # Stepped arched semicircular limestone pediment + barrel zinc hood
        n_seg = 6
        rx = dw * 0.56
        for k in range(n_seg):
            a0 = math.pi * (1.0 - k / n_seg)
            a1 = math.pi * (1.0 - (k + 1) / n_seg)
            pu0, pz0 = uc + math.cos(a0) * rx, z1 + 0.04 + math.sin(a0) * ped_h
            pu1, pz1 = uc + math.cos(a1) * rx, z1 + 0.04 + math.sin(a1) * ped_h
            # Zinc barrel roof hood extending back into Mansard
            q_roof = (
                frame.pt(pu0, d_front + 0.10, pz0),
                frame.pt(pu1, d_front + 0.10, pz1),
                frame.pt(pu1, d_back, pz1),
                frame.pt(pu0, d_back, pz0),
            )
            _add_quad(bm, *(q_roof if not flip else tuple(reversed(q_roof))), MAT_ZINC_ROOF)
            # Limestone tympanum face
            q_tym = (
                frame.pt(pu0, d_front + 0.05, z1 + 0.04),
                frame.pt(pu1, d_front + 0.05, z1 + 0.04),
                frame.pt(pu1, d_front + 0.05, pz1),
                frame.pt(pu0, d_front + 0.05, pz0),
            )
            _add_quad(bm, *(q_tym if not flip else tuple(reversed(q_tym))), MAT_LIMESTONE)
    else:
        # Classical triangular pediment + pitched zinc hood
        apex_z = z1 + 0.05 + ped_h
        for s_u0, s_u1, s_z0, s_z1 in (
            (u0 - 0.08, uc, z1 + 0.05, apex_z),
            (uc, u1 + 0.08, apex_z, z1 + 0.05),
        ):
            q_roof = (
                frame.pt(s_u0, d_front + 0.10, s_z0),
                frame.pt(s_u1, d_front + 0.10, s_z1),
                frame.pt(s_u1, d_back, s_z1),
                frame.pt(s_u0, d_back, s_z0),
            )
            _add_quad(bm, *(q_roof if not flip else tuple(reversed(q_roof))), MAT_ZINC_ROOF)
        # Triangular limestone tympanum
        vt0 = bm.verts.new(frame.pt(u0 - 0.04, d_front + 0.05, z1 + 0.05))
        vt1 = bm.verts.new(frame.pt(u1 + 0.04, d_front + 0.05, z1 + 0.05))
        vt2 = bm.verts.new(frame.pt(uc, d_front + 0.05, apex_z - 0.04))
        try:
            f = bm.faces.new((vt0, vt1, vt2) if not flip else (vt2, vt1, vt0))
            f.material_index = MAT_LIMESTONE
            f.smooth = False
        except ValueError:
            pass

    if is_corner_crown:
        # Ornate wrought-iron roof finial crowning the pan coupé corner dormer!
        _add_cylinder_z(
            bm,
            frame.pt(uc, d_front - 0.25, 0.0),
            z1 + ped_h + 0.02,
            z1 + ped_h + 1.05,
            0.09,
            0.015,
            segs=8,
            mat_idx=MAT_WROUGHT_IRON,
            smooth=True,
        )


def _add_mansard_slope_panel(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    u0: float,
    u1: float,
    z_eave: float,
    mansard_h: float,
    mansard_inset: float,
    seam_spacing: float = 1.65,
) -> None:
    """Build a steep standing-seam blue-grey zinc Mansard slope panel (brisis) with 3D batten ribs."""
    flip = frame.right.cross(frame.up).dot(frame.outward) < 0.0
    z_top = z_eave + mansard_h
    p0 = frame.pt(u0, 0.08, z_eave)
    p1 = frame.pt(u1, 0.08, z_eave)
    p2 = frame.pt(u1, -mansard_inset, z_top)
    p3 = frame.pt(u0, -mansard_inset, z_top)
    _add_quad(bm, *( (p0, p1, p2, p3) if not flip else (p3, p2, p1, p0) ), MAT_ZINC_ROOF)

    # 3D standing-seam zinc batten ribs running up the steep slope
    span = u1 - u0
    n_seams = max(2, int(round(span / seam_spacing)))
    for i in range(n_seams + 1):
        us = u0 + (span * i) / n_seams
        sb = frame.pt(us, 0.10, z_eave)
        st = frame.pt(us, -mansard_inset + 0.02, z_top)
        _add_prism_between(bm, sb, st, frame.right, frame.outward, 0.024, 0.026, MAT_ZINC_ROOF)

    # Zinc gutter molding at eave & ridge flashing roll at top of brisis
    _add_box_in_frame(bm, frame, u0, u1, 0.04, 0.16, z_eave - 0.04, z_eave + 0.08, MAT_ZINC_ROOF)
    _add_box_in_frame(bm, frame, u0, u1, -mansard_inset - 0.05, -mansard_inset + 0.06, z_top - 0.04, z_top + 0.09, MAT_ZINC_ROOF)


def _add_chimney_cluster(
    bm: bmesh.types.BMesh,
    center_xy: Vector,
    align_dir: Vector,
    z_roof: float,
    rng: random.Random,
) -> None:
    """Build a Parisian masonry chimney stack crowned with a cluster of 3–5 terracotta chimney pots (mitrons)."""
    n_pots = rng.randint(3, 5)
    stack_len = 0.50 + n_pots * 0.34
    stack_w = 0.54
    stack_h = rng.uniform(1.05, 1.45)

    r_dir = align_dir.normalized()
    o_dir = Vector((-r_dir.y, r_dir.x, 0.0)).normalized()
    f = FacadeFrame(Vector((center_xy.x, center_xy.y, 0.0)), r_dir, o_dir)

    # Cream limestone masonry stack + terracotta/brick cap collar
    _add_box_in_frame(bm, f, -stack_len * 0.5, stack_len * 0.5, -stack_w * 0.5, stack_w * 0.5, z_roof - 0.35, z_roof + stack_h, MAT_LIMESTONE)
    _add_box_in_frame(
        bm, f, -stack_len * 0.5 - 0.06, stack_len * 0.5 + 0.06, -stack_w * 0.5 - 0.06, stack_w * 0.5 + 0.06,
        z_roof + stack_h, z_roof + stack_h + 0.14, MAT_TERRACOTTA,
    )

    # Row of iconic flared cylindrical Parisian terracotta chimney pots!
    z_pot_base = z_roof + stack_h + 0.14
    for pi in range(n_pots):
        u_pot = -stack_len * 0.38 + (stack_len * 0.76 * pi) / max(1, n_pots - 1)
        d_pot = rng.uniform(-0.04, 0.04)
        pot_h = rng.uniform(0.54, 0.78)
        p_xy = f.pt(u_pot, d_pot, 0.0)
        _add_cylinder_z(bm, p_xy, z_pot_base, z_pot_base + pot_h, 0.115, 0.088, segs=6, mat_idx=MAT_TERRACOTTA, smooth=True, cap_top=False)
        # Flared terracotta collar lip at top of pot
        _add_cylinder_z(bm, p_xy, z_pot_base + pot_h - 0.05, z_pot_base + pot_h + 0.04, 0.095, 0.112, segs=6, mat_idx=MAT_TERRACOTTA, smooth=True, cap_top=True)


def _sample_variant_params(seed: int) -> dict:
    """Generate deterministic architectural DNA for Haussmann variant seed (e.g. seeds 101..110)."""
    rng = random.Random(int(seed) * 7919 + 1853)
    # 6 stories + steep Mansard (7th habitable attic level): total height 20.8..23.4m
    h_ground = round(rng.uniform(4.12, 4.30), 2)
    h_f2 = round(rng.uniform(2.96, 3.12), 2)  # Étage noble
    h_f3 = round(rng.uniform(2.64, 2.78), 2)
    h_f4 = round(rng.uniform(2.54, 2.66), 2)
    h_f5 = round(rng.uniform(2.48, 2.60), 2)
    h_f6 = round(rng.uniform(2.26, 2.40), 2)
    mansard_h = round(rng.uniform(2.95, 3.30), 2)
    terrasson_h = round(rng.uniform(0.75, 0.95), 2)

    return {
        "seed": int(seed),
        "rng": rng,
        "floor_heights": [h_ground, h_f2, h_f3, h_f4, h_f5, h_f6],
        "mansard_h": mansard_h,
        "mansard_inset": round(rng.uniform(0.98, 1.18), 2),
        "terrasson_h": terrasson_h,
        "recess_d": round(rng.uniform(0.18, 0.22), 3),  # Strictly within 18-22 cm spec!
        "balcony_motif": rng.choice(["diamond", "cross"]),
        "dormer_style": rng.choice(["arched", "triangular"]),
        "shutter_floors": {
            2: rng.random() < 0.72,
            3: rng.random() < 0.78,
            4: rng.random() < 0.65,
            5: rng.random() < 0.55,
            6: rng.random() < 0.45,
        },
        "bay_pref": rng.choice([4, 5]),
    }


def _build_facade_elevation(
    bm: bmesh.types.BMesh,
    frame: FacadeFrame,
    width: float,
    params: dict,
    n_bays_override: int | None = None,
    is_corner_pan_coupe: bool = False,
    wrap_balcony_left: bool = False,
    wrap_balcony_right: bool = False,
    add_quoin_left: bool = True,
    add_quoin_right: bool = True,
    ground_base_z: float = -2.6,
) -> dict:
    """Construct a complete 6-story + Mansard Haussmann elevation along ``frame`` for ``u in [0, width]``."""
    fh = params["floor_heights"]
    z_levels = [0.0]
    for h in fh:
        z_levels.append(z_levels[-1] + h)
    z_cornice = z_levels[-1]
    mansard_h = params["mansard_h"]
    mansard_inset = params["mansard_inset"]
    recess_d = params["recess_d"]
    motif = params["balcony_motif"]
    dormer_style = params["dormer_style"]
    shutter_floors = params["shutter_floors"]

    if n_bays_override is not None:
        n_bays = max(1, int(n_bays_override))
    elif is_corner_pan_coupe:
        n_bays = 1
    else:
        n_bays = max(2, min(6, int(round(width / 3.35))))
        if abs(width / params["bay_pref"] - 3.3) < 0.65:
            n_bays = params["bay_pref"]

    bay_w = width / n_bays
    bay_centers = [(i + 0.5) * bay_w for i in range(n_bays)]

    # 0. Grounded Parisian sidewalk / basement foundation skirt (y = -2.6m .. 0.0m, zero floating!)
    _add_box_in_frame(bm, frame, 0.0, width, -0.35, 0.34, ground_base_z, 0.0, MAT_LIMESTONE, skip_back=True)

    # 1. Ground Floor (Rez-de-chaussée, 0..~4.2m): Rusticated plinth + arched shopfronts
    for bi in range(n_bays):
        _add_arched_shopfront_bay(
            bm, frame, bi * bay_w, (bi + 1) * bay_w, z_levels[0], z_levels[1], recess_d=0.22,
        )

    # Grand Entresol / Ground-to-2nd Floor sculpted stone belt cornice
    _add_box_in_frame(bm, frame, 0.0, width, 0.0, 0.24, z_levels[1] - 0.14, z_levels[1] + 0.08, MAT_LIMESTONE, skip_back=True, weather_bot=0.80, weather_top=0.10)

    # 2. Floors 2..6 (indices 1..5 in z_levels)
    for fl_idx in range(1, 6):
        fl_num = fl_idx + 1  # 2, 3, 4, 5, 6
        z0 = z_levels[fl_idx]
        z1 = z_levels[fl_idx + 1]
        is_cont_balc = fl_num in (2, 5)
        is_noble = fl_num == 2
        use_shutters = bool(shutter_floors.get(fl_num, False)) and not is_corner_pan_coupe

        # Horizontal stringcourse / belt course at floor transition (Floors 3, 4, 6)
        if fl_num in (3, 4, 6):
            _add_box_in_frame(bm, frame, 0.0, width, 0.0, 0.11, z0 - 0.06, z0 + 0.06, MAT_LIMESTONE, skip_back=True, weather_bot=0.65, weather_top=0.10)

        for bi in range(n_bays):
            _add_upper_window_bay(
                bm,
                frame,
                bi * bay_w,
                (bi + 1) * bay_w,
                z0,
                z1,
                recess_d=recess_d,
                has_continuous_balcony=is_cont_balc,
                has_shutters=use_shutters,
                balcony_motif=motif,
                is_noble_floor=is_noble,
            )

        # Continuous ornate wrought-iron balconies on Floor 2 (2e) and Floor 5 (5e)!
        if is_cont_balc:
            balc_proj = 0.62 if fl_num == 2 else 0.54
            u_b0 = -0.02 if wrap_balcony_left else 0.08
            u_b1 = width + 0.02 if wrap_balcony_right else width - 0.08
            _add_continuous_balcony(
                bm,
                frame,
                u0=u_b0,
                u1=u_b1,
                z_deck=z0 + 0.08,
                proj=balc_proj,
                bay_centers=bay_centers,
                motif=motif,
                add_end_returns=not (wrap_balcony_left and wrap_balcony_right),
            )

    # Vertical stone party-wall quoin pilasters distinguishing adjacent Haussmann variants
    if add_quoin_left and not is_corner_pan_coupe:
        _add_box_in_frame(bm, frame, 0.0, 0.24, 0.0, 0.055, z_levels[1], z_cornice - 0.35, MAT_LIMESTONE, skip_back=True)
    if add_quoin_right and not is_corner_pan_coupe:
        _add_box_in_frame(bm, frame, width - 0.24, width, 0.0, 0.055, z_levels[1], z_cornice - 0.35, MAT_LIMESTONE, skip_back=True)

    # 3. Projecting Parisian Dentil Top Cornice at Floor 6 top
    _add_dentil_cornice(bm, frame, 0.0, width, z_cornice, proj=0.46)

    # 4. Steep Standing-Seam Blue-Grey Zinc Mansard Slope + Aligned Dormer Windows (老虎窗)
    _add_mansard_slope_panel(bm, frame, 0.0, width, z_cornice, mansard_h, mansard_inset)
    for bi, uc in enumerate(bay_centers):
        # Place dormers on every bay (or alternate on 5-bay wide buildings to avoid crowding)
        if n_bays >= 5 and (bi % 2 == 1) and not is_corner_pan_coupe:
            continue
        _add_mansard_dormer(
            bm,
            frame,
            uc=uc,
            z_eave=z_cornice,
            mansard_h=mansard_h,
            mansard_inset=mansard_inset,
            style=dormer_style,
            is_corner_crown=is_corner_pan_coupe,
        )

    return {
        "z_cornice": z_cornice,
        "z_mansard_top": z_cornice + mansard_h,
        "z_ridge": z_cornice + mansard_h + params["terrasson_h"],
        "mansard_inset": mansard_inset,
        "bay_centers": bay_centers,
    }


def _add_wing_footprint_shell(
    bm: bmesh.types.BMesh,
    wing_frame: FacadeFrame,
    total_len: float,
    depth: float,
    seeds: list[int],
    chamfer_left: bool = True,
    chamfer_right: bool = True,
    ground_base_z: float = -2.6,
) -> dict:
    """Build a complete cohesive multi-building Haussmann street wing with 45° chamfered corners (pan coupé),
    full returned side elevations, sealed Mansard terrasson roofs, and terracotta chimney clusters!

    ``wing_frame`` origin is at the front-left corner of the wing rectangle:
    - ``u in [0, total_len]`` runs along the front street facade (left -> right when facing facade).
    - ``d = 0`` is the front facade plane; ``d = -depth`` is the rear wall.
    """
    n_bld = len(seeds)
    chamfer_leg = 2.75  # 45° chamfer leg -> diagonal pan coupé facade width = 2.75 * sqrt(2) = 3.89m!
    chamfer_w = chamfer_leg * math.sqrt(2.0)

    u_front_start = chamfer_leg if chamfer_left else 0.0
    u_front_end = total_len - (chamfer_leg if chamfer_right else 0.0)
    front_usable = u_front_end - u_front_start
    seg_w = front_usable / max(1, n_bld)

    # Pre-sample architectural DNA for every building in this wing
    variants = [_sample_variant_params(s) for s in seeds]
    avg_cornice = sum(sum(v["floor_heights"]) for v in variants) / len(variants)
    avg_mansard_top = avg_cornice + sum(v["mansard_h"] for v in variants) / len(variants)

    right = wing_frame.right
    out = wing_frame.outward
    flip = right.cross(Vector((0, 0, 1))).dot(out) < 0.0

    # Helper to add a closed polygon cap on top of Mansard terrasson roof
    def _add_roof_cap_quad(p0, p1, p2, p3, z_lo, z_hi):
        # Upper shallow zinc terrasson deck (slightly pitched to center ridge!)
        # p0..p3 are outer brisis top corners (front-L, front-R, back-R, back-L) at z_lo
        mid_f = (p0 + p1) * 0.5
        mid_b = (p3 + p2) * 0.5
        # Create inner ridge bar inset by 3.0m
        c_pts = [p0, p1, p2, p3]
        ctr = (p0 + p1 + p2 + p3) * 0.25
        inner = [p.lerp(ctr, 0.36) + Vector((0, 0, z_hi - z_lo)) for p in c_pts]
        for i in range(4):
            j = (i + 1) % 4
            q = (c_pts[i], c_pts[j], inner[j], inner[i])
            _add_quad(bm, *(q if not flip else tuple(reversed(q))), MAT_ZINC_ROOF)
        _add_quad(bm, *(tuple(inner) if not flip else tuple(reversed(inner))), MAT_ZINC_ROOF)

    # 1. Build front street facade buildings (1 per seed!) + rear enclosures + terrasson roofs + chimneys
    max_z_overall = 0.0
    for bi, v in enumerate(variants):
        u0 = u_front_start + bi * seg_w
        u1 = u0 + seg_w
        b_origin = wing_frame.pt(u0, 0.0, 0.0)
        b_frame = FacadeFrame(b_origin, right, out)

        info = _build_facade_elevation(
            bm,
            b_frame,
            width=seg_w,
            params=v,
            is_corner_pan_coupe=False,
            wrap_balcony_left=(bi == 0 and chamfer_left),
            wrap_balcony_right=(bi == n_bld - 1 and chamfer_right),
            add_quoin_left=True,
            add_quoin_right=True,
            ground_base_z=ground_base_z,
        )
        z_c = info["z_cornice"]
        z_mt = info["z_mansard_top"]
        z_r = info["z_ridge"]
        m_ins = info["mansard_inset"]
        max_z_overall = max(max_z_overall, z_r + 2.2)

        # Solid rear masonry enclosure (clean courtyard wall + belt courses + zinc Mansard slope)
        back_origin = wing_frame.pt(u1, -depth, 0.0)
        back_frame = FacadeFrame(back_origin, -right, -out)
        _add_box_in_frame(bm, back_frame, 0.0, seg_w, -0.35, 0.15, ground_base_z, z_c, MAT_LIMESTONE, skip_back=True)
        for z_band in (4.2, z_c):
            _add_box_in_frame(bm, back_frame, 0.0, seg_w, 0.0, 0.24, z_band - 0.16, z_band + 0.05, MAT_LIMESTONE, skip_back=True)
        _add_mansard_slope_panel(bm, back_frame, 0.0, seg_w, z_c, v["mansard_h"], m_ins, seam_spacing=3.5)

        # Party-wall step caps tucked strictly inside Mansard inset so they never poke through the zinc slope!
        _add_box_in_frame(bm, wing_frame, u0, u0 + 0.35, -depth + m_ins, -m_ins, z_c - 1.2, z_mt, MAT_LIMESTONE)
        _add_box_in_frame(bm, wing_frame, u1 - 0.35, u1, -depth + m_ins, -m_ins, z_c - 1.2, z_mt, MAT_LIMESTONE)

        # Upper zinc terrasson deck capping the building
        p_fl = wing_frame.pt(u0, -m_ins, z_mt)
        p_fr = wing_frame.pt(u1, -m_ins, z_mt)
        p_br = wing_frame.pt(u1, -depth + m_ins, z_mt)
        p_bl = wing_frame.pt(u0, -depth + m_ins, z_mt)
        _add_roof_cap_quad(p_fl, p_fr, p_br, p_bl, z_mt, z_r)

        # 2 Parisian terracotta chimney clusters per building along party walls & ridge!
        rng = v["rng"]
        for ch_u, ch_d in (
            (u0 + 0.75, -depth * 0.28),
            (u1 - 0.75, -depth * 0.62),
        ):
            _add_chimney_cluster(bm, wing_frame.pt(ch_u, ch_d, 0.0), out, z_r - 0.15, rng)

    # 2. Left End: 45° Chamfered Corner (pan coupé) + Full Returned Left Side Facade!
    v_left = variants[0]
    side_len_left = depth - (chamfer_leg if chamfer_left else 0.0)
    if chamfer_left:
        # 45° corner runs from (u=0, d=-chamfer_leg) to (u=chamfer_leg, d=0)
        p_c0 = wing_frame.pt(0.0, -chamfer_leg, 0.0)
        p_c1 = wing_frame.pt(chamfer_leg, 0.0, 0.0)
        c_right = (p_c1 - p_c0).normalized()
        c_out = (out - right).normalized()
        c_frame = FacadeFrame(p_c0, c_right, c_out)
        c_info = _build_facade_elevation(
            bm,
            c_frame,
            width=chamfer_w,
            params=v_left,
            n_bays_override=1,
            is_corner_pan_coupe=True,
            wrap_balcony_left=True,
            wrap_balcony_right=True,
            add_quoin_left=False,
            add_quoin_right=False,
            ground_base_z=ground_base_z,
        )
        # Fill triangular corner roof deck behind the 45° chamfered mansard
        m_ins = c_info["mansard_inset"]
        z_mt = c_info["z_mansard_top"]
        z_r = c_info["z_ridge"]
        # Solid limestone triangular fill inside corner behind cornice + zinc roof cap
        tri_top = [
            wing_frame.pt(chamfer_leg, -m_ins, z_mt),
            wing_frame.pt(m_ins, -chamfer_leg, z_mt),
            wing_frame.pt(chamfer_leg, -chamfer_leg, z_r),
        ]
        vt = [bm.verts.new(p) for p in tri_top]
        try:
            f = bm.faces.new(vt if not flip else list(reversed(vt)))
            f.material_index = MAT_ZINC_ROOF
            f.smooth = False
        except ValueError:
            pass
        # Cap rear corner block behind chamfer triangle — inset 0.32m from side wall so returned side windows stay 100% open!
        _add_box_in_frame(bm, wing_frame, 0.32, chamfer_leg, -depth + 0.32, -chamfer_leg, ground_base_z, c_info["z_cornice"] - 0.1, MAT_LIMESTONE)
        _add_roof_cap_quad(
            wing_frame.pt(m_ins, -chamfer_leg, z_mt),
            wing_frame.pt(chamfer_leg, -chamfer_leg, z_mt),
            wing_frame.pt(chamfer_leg, -depth + m_ins, z_mt),
            wing_frame.pt(m_ins, -depth + m_ins, z_mt),
            z_mt,
            z_r,
        )

    # Full returned Left Side Facade (u = 0, running from d = -depth to d = -chamfer_leg)
    left_origin = wing_frame.pt(0.0, -depth, 0.0)
    left_frame = FacadeFrame(left_origin, out, -right)
    _build_facade_elevation(
        bm,
        left_frame,
        width=side_len_left,
        params=v_left,
        n_bays_override=3,
        is_corner_pan_coupe=False,
        wrap_balcony_left=False,
        wrap_balcony_right=chamfer_left,
        ground_base_z=ground_base_z,
    )

    # 3. Right End: 45° Chamfered Corner (pan coupé) + Full Returned Right Side Facade!
    v_right = variants[-1]
    side_len_right = depth - (chamfer_leg if chamfer_right else 0.0)
    if chamfer_right:
        p_c0 = wing_frame.pt(total_len - chamfer_leg, 0.0, 0.0)
        p_c1 = wing_frame.pt(total_len, -chamfer_leg, 0.0)
        c_right = (p_c1 - p_c0).normalized()
        c_out = (out + right).normalized()
        c_frame = FacadeFrame(p_c0, c_right, c_out)
        c_info = _build_facade_elevation(
            bm,
            c_frame,
            width=chamfer_w,
            params=v_right,
            n_bays_override=1,
            is_corner_pan_coupe=True,
            wrap_balcony_left=True,
            wrap_balcony_right=True,
            add_quoin_left=False,
            add_quoin_right=False,
            ground_base_z=ground_base_z,
        )
        m_ins = c_info["mansard_inset"]
        z_mt = c_info["z_mansard_top"]
        z_r = c_info["z_ridge"]
        tri_top = [
            wing_frame.pt(total_len - chamfer_leg, -m_ins, z_mt),
            wing_frame.pt(total_len - chamfer_leg, -chamfer_leg, z_r),
            wing_frame.pt(total_len - m_ins, -chamfer_leg, z_mt),
        ]
        vt = [bm.verts.new(p) for p in tri_top]
        try:
            f = bm.faces.new(vt if not flip else list(reversed(vt)))
            f.material_index = MAT_ZINC_ROOF
            f.smooth = False
        except ValueError:
            pass
        # Inset 0.32m from right side facade so returned side windows & shopfronts stay 100% open and recessed!
        _add_box_in_frame(bm, wing_frame, total_len - chamfer_leg, total_len - 0.32, -depth + 0.32, -chamfer_leg, ground_base_z, c_info["z_cornice"] - 0.1, MAT_LIMESTONE)
        _add_roof_cap_quad(
            wing_frame.pt(total_len - chamfer_leg, -chamfer_leg, z_mt),
            wing_frame.pt(total_len - m_ins, -chamfer_leg, z_mt),
            wing_frame.pt(total_len - m_ins, -depth + m_ins, z_mt),
            wing_frame.pt(total_len - chamfer_leg, -depth + m_ins, z_mt),
            z_mt,
            z_r,
        )

    # Full returned Right Side Facade (u = total_len, running from d = -chamfer_leg to d = -depth)
    right_origin = wing_frame.pt(total_len, -(chamfer_leg if chamfer_right else 0.0), 0.0)
    right_frame = FacadeFrame(right_origin, -out, right)
    _build_facade_elevation(
        bm,
        right_frame,
        width=side_len_right,
        params=v_right,
        n_bays_override=3,
        is_corner_pan_coupe=False,
        wrap_balcony_left=chamfer_right,
        wrap_balcony_right=False,
        ground_base_z=ground_base_z,
    )

    return {
        "buildings": n_bld,
        "max_z": round(max_z_overall, 2),
        "avg_cornice_z": round(avg_cornice, 2),
        "avg_mansard_top_z": round(avg_mansard_top, 2),
    }


def _finalize_bmesh_to_mesh(bm: bmesh.types.BMesh, mesh_name: str) -> bpy.types.Mesh:
    """Triangulate N-gons, update exact outward normals, and copy WeatheringHint float attribute to mesh."""
    wl_bm = bm.verts.layers.float.get(WEATHERING_ATTR_NAME)
    ngons = [f for f in bm.faces if len(f.verts) > 4]
    if ngons:
        bmesh.ops.triangulate(bm, faces=ngons)
    bm.normal_update()

    # Capture per-vertex weathering float values BEFORE bm.free()
    bm.verts.ensure_lookup_table()
    w_arr = [float(v[wl_bm]) for v in bm.verts] if wl_bm is not None else None

    mesh = bpy.data.meshes.new(mesh_name)
    bm.to_mesh(mesh)
    bm.free()

    if w_arr is not None and len(w_arr) == len(mesh.vertices):
        attr = mesh.attributes.get(WEATHERING_ATTR_NAME)
        if attr is None:
            attr = mesh.attributes.new(name=WEATHERING_ATTR_NAME, type="FLOAT", domain="POINT")
        attr.data.foreach_set("value", w_arr)

    mesh.validate(clean_customdata=False)
    mesh.update()
    return mesh


def _create_box_collider(
    name: str,
    three_min: tuple[float, float, float],
    three_max: tuple[float, float, float],
    anchor_three: tuple[float, float, float],
) -> bpy.types.Object:
    """Create a lightweight 12-tri ``COL_`` static collider box in block-local Blender coordinates."""
    ax, ay, az = anchor_three
    p0 = three_to_blender(three_min[0] - ax, three_min[1] - ay, three_min[2] - az)
    p1 = three_to_blender(three_max[0] - ax, three_max[1] - ay, three_max[2] - az)
    xb0, xb1 = min(p0[0], p1[0]), max(p0[0], p1[0])
    yb0, yb1 = min(p0[1], p1[1]), max(p0[1], p1[1])
    zb0, zb1 = min(p0[2], p1[2]), max(p0[2], p1[2])

    bm = bmesh.new()
    vs = [
        bm.verts.new((xb0, yb0, zb0)),
        bm.verts.new((xb1, yb0, zb0)),
        bm.verts.new((xb1, yb1, zb0)),
        bm.verts.new((xb0, yb1, zb0)),
        bm.verts.new((xb0, yb0, zb1)),
        bm.verts.new((xb1, yb0, zb1)),
        bm.verts.new((xb1, yb1, zb1)),
        bm.verts.new((xb0, yb1, zb1)),
    ]
    for q in (
        (0, 3, 2, 1),
        (4, 5, 6, 7),
        (0, 1, 5, 4),
        (2, 3, 7, 6),
        (1, 2, 6, 5),
        (3, 0, 4, 7),
    ):
        bm.faces.new(tuple(vs[i] for i in q))
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.normal_update()

    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()

    col_obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(col_obj)
    col_obj.hide_render = True
    return col_obj


# ---------------------------------------------------------------------------
# Cycles OPTIX GPU Full-Scene AO + Architectural Weathering Stain Bake (UV1)
# ---------------------------------------------------------------------------

def _build_haussmann_ao_mat(bake_img: bpy.types.Image, distance: float = 2.6) -> bpy.types.Material:
    mat = bpy.data.materials.new("_TmpHauss_AO")
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 8
    ao.only_local = False  # Full-scene AO (mode='scene') including ground contact & neighbor walls!
    ao.inputs["Distance"].default_value = float(distance)
    nt.links.new(ao.outputs["AO"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_n.inputs["Surface"])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _build_haussmann_curv_mat(bake_img: bpy.types.Image) -> bpy.types.Material:
    mat = bpy.data.materials.new("_TmpHauss_Curv")
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    geom = nt.nodes.new("ShaderNodeNewGeometry")
    bevel = nt.nodes.new("ShaderNodeBevel")
    bevel.samples = 4
    bevel.inputs["Radius"].default_value = 0.045

    dot_n = nt.nodes.new("ShaderNodeVectorMath")
    dot_n.operation = "DOT_PRODUCT"
    nt.links.new(bevel.outputs["Normal"], dot_n.inputs[0])
    nt.links.new(geom.outputs["Normal"], dot_n.inputs[1])

    sub1 = nt.nodes.new("ShaderNodeMath")
    sub1.operation = "SUBTRACT"
    sub1.inputs[0].default_value = 1.0
    nt.links.new(dot_n.outputs["Value"], sub1.inputs[1])

    b_map = nt.nodes.new("ShaderNodeMapRange")
    b_map.clamp = True
    b_map.inputs["From Min"].default_value = 0.0
    b_map.inputs["From Max"].default_value = 0.16
    nt.links.new(sub1.outputs["Value"], b_map.inputs["Value"])

    p_map = nt.nodes.new("ShaderNodeMapRange")
    p_map.clamp = True
    p_map.inputs["From Min"].default_value = 0.44
    p_map.inputs["From Max"].default_value = 0.58
    nt.links.new(geom.outputs["Pointiness"], p_map.inputs["Value"])

    m1 = nt.nodes.new("ShaderNodeMath")
    m1.operation = "MULTIPLY"
    m1.inputs[1].default_value = 0.72
    nt.links.new(b_map.outputs["Result"], m1.inputs[0])

    m2 = nt.nodes.new("ShaderNodeMath")
    m2.operation = "MULTIPLY"
    m2.inputs[1].default_value = 0.28
    nt.links.new(p_map.outputs["Result"], m2.inputs[0])

    add = nt.nodes.new("ShaderNodeMath")
    add.operation = "ADD"
    add.use_clamp = True
    nt.links.new(m1.outputs["Value"], add.inputs[0])
    nt.links.new(m2.outputs["Value"], add.inputs[1])

    nt.links.new(add.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_n.inputs["Surface"])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _build_haussmann_weathering_stain_mat(bake_img: bpy.types.Image) -> bpy.types.Material:
    """Bake architectural dirt & weathering stain into B-channel:
    1) Wall-base rising damp & street splash (0.0m..1.20m above ground z=0) modulated by organic 3D noise
    2) Under-sill vertical rain-streak weathering (WeatheringHint vertex attribute * vertically-stretched noise)
    3) Short-range cavity grime (1 - AO_0.45m) inside grooves, corbels, dentils, and recesses
    """
    mat = bpy.data.materials.new("_TmpHauss_Stain")
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")

    tc = nt.nodes.new("ShaderNodeTexCoord")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tc.outputs["Object"], sep.inputs["Vector"])

    # 1. Wall-base rising damp & street splash (0..1.2m above z=0)
    damp_noise = nt.nodes.new("ShaderNodeTexNoise")
    damp_noise.inputs["Scale"].default_value = 2.4
    damp_noise.inputs["Detail"].default_value = 5.0
    nt.links.new(tc.outputs["Object"], damp_noise.inputs["Vector"])

    # Jitter tide-line height by ±0.22m so rising damp looks natural
    damp_jit = nt.nodes.new("ShaderNodeMapRange")
    damp_jit.clamp = True
    damp_jit.inputs["From Min"].default_value = 0.0
    damp_jit.inputs["From Max"].default_value = 1.0
    damp_jit.inputs["To Min"].default_value = -0.22
    damp_jit.inputs["To Max"].default_value = 0.22
    nt.links.new(damp_noise.outputs["Fac"], damp_jit.inputs["Value"])

    z_eff = nt.nodes.new("ShaderNodeMath")
    z_eff.operation = "ADD"
    nt.links.new(sep.outputs["Z"], z_eff.inputs[0])
    nt.links.new(damp_jit.outputs["Result"], z_eff.inputs[1])

    rising_damp = nt.nodes.new("ShaderNodeMapRange")
    rising_damp.clamp = True
    rising_damp.inputs["From Min"].default_value = 0.0
    rising_damp.inputs["From Max"].default_value = 1.20
    rising_damp.inputs["To Min"].default_value = 0.92
    rising_damp.inputs["To Max"].default_value = 0.0
    nt.links.new(z_eff.outputs["Value"], rising_damp.inputs["Value"])

    # 2. Under-sill vertical rain-streak weathering (窗台下雨痕)
    w_attr = nt.nodes.new("ShaderNodeAttribute")
    w_attr.attribute_name = WEATHERING_ATTR_NAME

    streak_map = nt.nodes.new("ShaderNodeMapping")
    # High horizontal frequency, low vertical Z frequency -> crisp vertical rain drip streaks!
    streak_map.inputs["Scale"].default_value = (7.5, 7.5, 0.75)
    nt.links.new(tc.outputs["Object"], streak_map.inputs["Vector"])

    streak_noise = nt.nodes.new("ShaderNodeTexNoise")
    streak_noise.inputs["Scale"].default_value = 1.6
    streak_noise.inputs["Detail"].default_value = 6.0
    streak_noise.inputs["Roughness"].default_value = 0.68
    nt.links.new(streak_map.outputs["Vector"], streak_noise.inputs["Vector"])

    streak_contrast = nt.nodes.new("ShaderNodeMapRange")
    streak_contrast.clamp = True
    streak_contrast.inputs["From Min"].default_value = 0.34
    streak_contrast.inputs["From Max"].default_value = 0.76
    streak_contrast.inputs["To Min"].default_value = 0.18
    streak_contrast.inputs["To Max"].default_value = 1.0
    nt.links.new(streak_noise.outputs["Fac"], streak_contrast.inputs["Value"])

    sill_streaks = nt.nodes.new("ShaderNodeMath")
    sill_streaks.operation = "MULTIPLY"
    sill_streaks.use_clamp = True
    nt.links.new(w_attr.outputs["Fac"], sill_streaks.inputs[0])
    nt.links.new(streak_contrast.outputs["Result"], sill_streaks.inputs[1])

    # 3. Short-range cavity grime
    ao_cav = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao_cav.samples = 4
    ao_cav.only_local = False
    ao_cav.inputs["Distance"].default_value = 0.50

    inv_ao = nt.nodes.new("ShaderNodeMath")
    inv_ao.operation = "SUBTRACT"
    inv_ao.use_clamp = True
    inv_ao.inputs[0].default_value = 1.0
    nt.links.new(ao_cav.outputs["AO"], inv_ao.inputs[1])

    cav_scaled = nt.nodes.new("ShaderNodeMath")
    cav_scaled.operation = "MULTIPLY"
    cav_scaled.inputs[1].default_value = 0.80
    nt.links.new(inv_ao.outputs["Value"], cav_scaled.inputs[0])

    # Combine: max(rising_damp, sill_streaks, cavity_grime)
    m_ds = nt.nodes.new("ShaderNodeMath")
    m_ds.operation = "MAXIMUM"
    nt.links.new(rising_damp.outputs["Result"], m_ds.inputs[0])
    nt.links.new(sill_streaks.outputs["Value"], m_ds.inputs[1])

    m_all = nt.nodes.new("ShaderNodeMath")
    m_all.operation = "MAXIMUM"
    m_all.use_clamp = True
    nt.links.new(m_ds.outputs["Value"], m_all.inputs[0])
    nt.links.new(cav_scaled.outputs["Value"], m_all.inputs[1])

    nt.links.new(m_all.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_n.inputs["Surface"])
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _bake_haussmann_weathering_mask(
    obj: bpy.types.Object,
    out_mask_path: Path,
    resolution: int = 1024,
    uv1_name: str = "UVMap_AO",
    ao_samples: int = 10,
    aux_samples: int = 4,
    margin: int = 6,
    target_material_indices: list[int] | None = None,
) -> dict:
    """Run full-scene Cycles OPTIX GPU bake (mode='scene') packing (R=AO+subtle stain, G=Curvature, B=Dirt/RainStain)."""
    out_mask_path.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    gpu_info = configure_cycles_gpu(scene=scene, samples=ao_samples, use_denoising=False)
    area_m2 = compute_surface_area_m2(obj)
    res = int(resolution)

    # Create temporary ground contact occluder plane at z = 0 so full-scene AO grounds the plinth cleanly
    bpy.ops.mesh.primitive_plane_add(size=240.0, location=(0.0, 0.0, 0.0))
    ground_occ = bpy.context.active_object
    ground_occ.name = "_TmpBakeGroundOccluder"

    orig_mats = list(obj.data.materials)
    orig_hide = {o: o.hide_render for o in bpy.data.objects}
    orig_samples = scene.cycles.samples
    orig_denoise = scene.cycles.use_denoising

    # Keep target block + temporary ground occluder visible for mode='scene'
    for o in bpy.data.objects:
        if o in (obj, ground_occ):
            o.hide_render = False
        elif o.name.startswith("COL_"):
            o.hide_render = True
        else:
            o.hide_render = True  # Avoid cross-block contamination when baking centered at local origin

    img_ao = bpy.data.images.new("_HBake_AO", width=res, height=res, alpha=False, float_buffer=True)
    img_curv = bpy.data.images.new("_HBake_Curv", width=res, height=res, alpha=False, float_buffer=True)
    img_stain = bpy.data.images.new("_HBake_Stain", width=res, height=res, alpha=False, float_buffer=True)

    mat_ao = _build_haussmann_ao_mat(img_ao, distance=2.6)
    mat_curv = _build_haussmann_curv_mat(img_curv)
    mat_stain = _build_haussmann_weathering_stain_mat(img_stain)

    def _run_pass(temp_mat: bpy.types.Material, samples: int) -> None:
        scene.cycles.samples = max(1, int(samples))
        for i in range(len(obj.data.materials)):
            obj.data.materials[i] = temp_mat
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.bake(type="EMIT", uv_layer=uv1_name, margin=int(margin), use_clear=True)

    t0 = time.perf_counter()
    try:
        scene.cycles.use_denoising = False
        _run_pass(mat_ao, ao_samples)
        _run_pass(mat_curv, aux_samples)
        _run_pass(mat_stain, aux_samples)

        n_pix = res * res
        b_ao = np.empty(n_pix * 4, dtype=np.float32)
        b_curv = np.empty(n_pix * 4, dtype=np.float32)
        b_stain = np.empty(n_pix * 4, dtype=np.float32)
        img_ao.pixels.foreach_get(b_ao)
        img_curv.pixels.foreach_get(b_curv)
        img_stain.pixels.foreach_get(b_stain)

        raw_ao = np.clip(b_ao[0::4], 0.0, 1.0)
        g_curv = np.clip(b_curv[0::4], 0.0, 1.0)
        b_dirt = np.clip(b_stain[0::4], 0.0, 1.0)

        # Blend subtle weathering darkening (16%) into R so standard glTF aoMap visibly reveals
        # wall-base rising damp & under-sill rain streaks in Three.js while keeping crisp full-scene AO!
        r_ao = np.clip(raw_ao * (1.0 - 0.18 * b_dirt), 0.14, 1.0)

        packed = np.ones((n_pix, 4), dtype=np.float32)
        packed[:, 0] = r_ao
        packed[:, 1] = g_curv
        packed[:, 2] = b_dirt

        mask_img = bpy.data.images.new(out_mask_path.stem, width=res, height=res, alpha=False, float_buffer=False)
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
            "R_ao": {"min": float(r_ao.min()), "mean": float(r_ao.mean()), "max": float(r_ao.max())},
            "G_curvature": {"min": float(g_curv.min()), "mean": float(g_curv.mean()), "max": float(g_curv.max())},
            "B_dirt_weathering": {"min": float(b_dirt.min()), "mean": float(b_dirt.mean()), "max": float(b_dirt.max())},
        }
    finally:
        for i, m in enumerate(orig_mats):
            obj.data.materials[i] = m
        for o, hr in orig_hide.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass
        scene.cycles.samples = orig_samples
        scene.cycles.use_denoising = orig_denoise
        bpy.data.objects.remove(ground_occ, do_unlink=True)
        for m in (mat_ao, mat_curv, mat_stain):
            if m.users == 0:
                bpy.data.materials.remove(m)
        for im in (img_ao, img_curv, img_stain):
            bpy.data.images.remove(im)

    elapsed = time.perf_counter() - t0

    wired: list[str] = []
    for idx, mat in enumerate(obj.data.materials):
        if mat is None:
            continue
        if target_material_indices is not None and idx not in target_material_indices:
            continue
        wire_gltf_occlusion_mask(mat, loaded_mask, uv1_name=uv1_name)
        wired.append(mat.name)

    return {
        "mask_path": str(out_mask_path),
        "mask_image_name": loaded_mask.name,
        "resolution": res,
        "bake_seconds": round(elapsed, 3),
        "area_m2": round(area_m2, 2),
        "mode": "scene",
        "gpu_backend": gpu_info["backend"],
        "wired_materials": wired,
        "channel_stats": channel_stats,
    }


# ---------------------------------------------------------------------------
# 360° Multi-Tier Distant Paris Skyline Horizon Ring (2048x512 Ortho Plate)
# ---------------------------------------------------------------------------

def _configure_alpha_mask_material(
    mat: bpy.types.Material,
    img_path: Path,
    alpha_threshold: float = 0.42,
    double_sided: bool = False,
    roughness: float = 0.88,
    emissive_boost: float = 0.0,
) -> None:
    """Create a glTF 2.0 alphaMode=MASK Principled BSDF material (zero alpha-sort glitches, crisp cutouts)."""
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Metallic"].default_value = 0.0
    bsdf.inputs["Roughness"].default_value = float(roughness)
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = 0.15

    uv_n = nt.nodes.new("ShaderNodeUVMap")
    uv_n.uv_map = "UVMap"
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = _load_packed_image(img_path, colorspace="sRGB")
    nt.links.new(uv_n.outputs["UV"], tex.inputs["Vector"])
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])

    # Blender 5.3.1 glTF 2.0 exporter detects alphaMode="MASK" + alphaCutoff via Math GREATER_THAN on Alpha!
    clip_node = nt.nodes.new("ShaderNodeMath")
    clip_node.operation = "GREATER_THAN"
    clip_node.inputs[1].default_value = float(alpha_threshold)
    nt.links.new(tex.outputs["Alpha"], clip_node.inputs[0])
    nt.links.new(clip_node.outputs["Value"], bsdf.inputs["Alpha"])

    if emissive_boost > 0.0 and "Emission Color" in bsdf.inputs:
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = float(emissive_boost)

    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])

    if hasattr(mat, "blend_method"):
        try:
            mat.blend_method = "CLIP"
        except Exception:
            pass
    if hasattr(mat, "alpha_threshold"):
        mat.alpha_threshold = float(alpha_threshold)
    mat.use_backface_culling = not double_sided


def _render_horizon_panorama_plate(out_png: Path, mats: list[bpy.types.Material], samples: int = 32) -> Path:
    """Build a 6-building varied Haussmann facade strip and render a seamless 2048x512 Cycles OPTIX ortho RGBA plate."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    pano_w = 96.0  # 6 buildings x 16m = 96m (tiles 9x around R=136m at ~1:1 true meter scale!)
    pano_h = 24.0  # Maps across 512px height (96m / 24m = exact 4:1 ratio = 2048x512!)
    z_bot = -2.2
    z_top = z_bot + pano_h  # +21.8m -> wait: chimneys reach ~23.5m, so map 27.0m vertical into 2048x512!
    # Keep true 4:1 aspect: ortho_scale = 96.0 (width), height = 24.0m -> shift camera z center to +11.4m (covers z=-0.6..+23.4m)
    # Wait: let's make strip width = 104m (6 buildings @ 17.33m -> 104 / 4 = 26.0m height, covering z=-1.5..+24.5m with clean sky above chimneys!)
    pano_w = 104.0
    pano_h = pano_w * (512.0 / 2048.0)  # 26.0m exact!
    z_center = 11.2  # Covers z in [-1.8m, +24.2m] -> chimneys at 23.4m sit cleanly below top edge with crisp alpha!

    bm = bmesh.new()
    # Front strip centered on X in [-52, +52], facing -Y (outward = (0, -1, 0), right = (1, 0, 0))
    strip_frame = FacadeFrame(Vector((-pano_w * 0.5, 0.0, 0.0)), Vector((1.0, 0.0, 0.0)), Vector((0.0, -1.0, 0.0)))
    seeds = [101, 103, 105, 107, 109, 110]
    seg_w = pano_w / len(seeds)

    for bi, s in enumerate(seeds):
        v = _sample_variant_params(s)
        # Vary skyline silhouette organically across the 6 buildings
        height_scale = [0.95, 1.03, 0.90, 1.06, 0.98, 1.01][bi]
        v["floor_heights"] = [round(h * height_scale, 2) for h in v["floor_heights"]]
        b_frame = FacadeFrame(strip_frame.pt(bi * seg_w, 0.0, 0.0), Vector((1.0, 0.0, 0.0)), Vector((0.0, -1.0, 0.0)))
        info = _build_facade_elevation(
            bm, b_frame, width=seg_w, params=v, is_corner_pan_coupe=False, ground_base_z=-3.0,
        )
        # Solid backing wall strictly BELOW cornice so the steep blue-grey zinc Mansard roof & dormers show 100% cleanly!
        _add_box_in_frame(bm, b_frame, 0.0, seg_w, -1.6, -0.30, -3.0, info["z_cornice"] - 0.05, MAT_LIMESTONE)
        # Solid zinc backing wall behind the Mansard ridge (set behind -mansard_inset!) so zero sky pinholes peek under dormers
        _add_box_in_frame(bm, b_frame, 0.0, seg_w, -2.0, -info["mansard_inset"] - 0.05, info["z_cornice"] - 0.2, info["z_mansard_top"] - 0.02, MAT_ZINC_ROOF)
        # Terracotta chimney clusters for unmistakable Parisian skyline teeth!
        for cu in (bi * seg_w + 1.8, (bi + 0.55) * seg_w, (bi + 1) * seg_w - 2.0):
            _add_chimney_cluster(bm, strip_frame.pt(cu, -1.35, 0.0), Vector((0.0, -1.0, 0.0)), info["z_mansard_top"] - 0.1, v["rng"])

        # Add one subtle Parisian Haussmann zinc corner cupola dome on building index 3 for rich Paris skyline rhythm!
        if bi == 3:
            dome_c = strip_frame.pt((bi + 0.5) * seg_w, -1.2, 0.0)
            z_d = info["z_mansard_top"] - 0.2
            _add_cylinder_z(bm, dome_c, z_d, z_d + 1.4, 2.2, 1.85, 14, MAT_ZINC_ROOF, True, False)
            _add_cylinder_z(bm, dome_c, z_d + 1.4, z_d + 2.4, 1.85, 0.95, 14, MAT_ZINC_ROOF, True, False)
            _add_cylinder_z(bm, dome_c, z_d + 2.4, z_d + 3.0, 0.95, 0.22, 14, MAT_ZINC_ROOF, True, True)
            _add_cylinder_z(bm, dome_c, z_d + 3.0, z_d + 3.9, 0.08, 0.015, 8, MAT_WROUGHT_IRON, True, True)

    mesh = _finalize_bmesh_to_mesh(bm, "_TmpHorizonPlate_Mesh")
    plate_obj = bpy.data.objects.new("_TmpHorizonPlate", mesh)
    bpy.context.scene.collection.objects.link(plate_obj)
    for m in mats:
        plate_obj.data.materials.append(m)
    ensure_dual_uvs(plate_obj, real_world_tile_m=3.0, ao_angle_limit_deg=66.0, ao_island_margin=0.02)

    scene = bpy.context.scene
    prev_hide = {o: o.hide_render for o in bpy.data.objects}
    prev_cam = scene.camera
    prev_rx, prev_ry = scene.render.resolution_x, scene.render.resolution_y
    prev_transp = scene.render.film_transparent
    prev_fp = scene.render.filepath

    for o in bpy.data.objects:
        o.hide_render = o != plate_obj

    cam_data = bpy.data.cameras.new("_TmpPanoOrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = pano_w
    cam_data.clip_start = 0.1
    cam_data.clip_end = 100.0
    cam_obj = bpy.data.objects.new("_TmpPanoOrthoCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -25.0, z_center)
    cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)

    # Soft Parisian Golden Hour sunlight + cool sky fill for natural distant skyline contrast
    key_d = bpy.data.lights.new("_PanoSunKey", type="SUN")
    key_d.energy = 3.4
    key_d.color = (1.0, 0.84, 0.64)
    key_o = bpy.data.objects.new("_PanoSunKey", key_d)
    scene.collection.objects.link(key_o)
    key_o.rotation_euler = (math.radians(66.0), math.radians(10.0), math.radians(-38.0))

    fill_d = bpy.data.lights.new("_PanoSunFill", type="SUN")
    fill_d.energy = 1.35
    fill_d.color = (0.76, 0.86, 1.0)
    fill_o = bpy.data.objects.new("_PanoSunFill", fill_d)
    scene.collection.objects.link(fill_o)
    fill_o.rotation_euler = (math.radians(72.0), math.radians(-8.0), math.radians(145.0))

    try:
        configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
        scene.camera = cam_obj
        scene.render.resolution_x = 2048
        scene.render.resolution_y = 512
        scene.render.resolution_percentage = 100
        scene.render.film_transparent = True
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGBA"
        scene.render.filepath = str(out_png)
        bpy.ops.render.render(write_still=True)

        # Guarantee opaque bottom 12% skirt (zero pinhole/sea leaks along base seam!)
        img = bpy.data.images.load(str(out_png), check_existing=False)
        arr = np.empty(2048 * 512 * 4, dtype=np.float32)
        img.pixels.foreach_get(arr)
        rgba = arr.reshape((512, 2048, 4))
        # Bottom rows (0..54 in bottom-up Blender pixels) forced opaque muted Parisian limestone/street tone
        skirt_mask = rgba[:56, :, 3] < 0.99
        rgba[:56, :, 0] = np.where(skirt_mask, 0.24, rgba[:56, :, 0])
        rgba[:56, :, 1] = np.where(skirt_mask, 0.22, rgba[:56, :, 1])
        rgba[:56, :, 2] = np.where(skirt_mask, 0.20, rgba[:56, :, 2])
        rgba[:56, :, 3] = 1.0
        img.colorspace_settings.name = "Non-Color"
        img.pixels.foreach_set(rgba.ravel())
        img.filepath_raw = str(out_png)
        img.file_format = "PNG"
        img.save()
        bpy.data.images.remove(img)
    finally:
        scene.camera = prev_cam
        scene.render.resolution_x = prev_rx
        scene.render.resolution_y = prev_ry
        scene.render.film_transparent = prev_transp
        scene.render.filepath = prev_fp
        for o in (plate_obj, cam_obj, key_o, fill_o):
            bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.meshes.remove(mesh)
        bpy.data.cameras.remove(cam_data)
        bpy.data.lights.remove(key_d)
        bpy.data.lights.remove(fill_d)
        for o, hr in prev_hide.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass

    return out_png


def _build_horizon_ring_asset(layout_cfg: dict, shared_mats: list[bpy.types.Material]) -> dict:
    """Build ``skyline_horizon_ring``: seamless 360° two-tier Paris skyline ring + sealed bottom skirt."""
    ring_cfg = layout_cfg["horizon_ring"]
    pano_png = BAKE_DIR / "skyline_horizon_ring_pano.png"
    _render_horizon_panorama_plate(pano_png, shared_mats, samples=32)

    bm = bmesh.new()
    uv0 = bm.loops.layers.uv.new("UVMap")
    uv1 = bm.loops.layers.uv.new("UVMap_AO")

    def _add_inward_cylinder(radius: float, z_bot: float, z_top: float, segs: int, u_repeats: float, u_offset: float):
        bot_v = []
        top_v = []
        for i in range(segs + 1):
            ang = (2.0 * math.pi * i) / segs
            x = math.cos(ang) * radius
            y = math.sin(ang) * radius
            bot_v.append(bm.verts.new((x, y, z_bot)))
            top_v.append(bm.verts.new((x, y, z_top)))
        for i in range(segs):
            # Inward facing normal toward (0,0,0)!
            f = bm.faces.new((bot_v[i + 1], bot_v[i], top_v[i], top_v[i + 1]))
            f.material_index = 0
            f.smooth = True
            u0 = u_offset + (u_repeats * i) / segs
            u1 = u_offset + (u_repeats * (i + 1)) / segs
            uvs = ((u1, 0.0), (u0, 0.0), (u0, 1.0), (u1, 1.0))
            for loop, uv in zip(f.loops, uvs):
                loop[uv0].uv = uv
                loop[uv1].uv = uv

    # Inner tier (R=136m, y=-3.5..30.5m, 9 tiles around circumference -> true ~1:1 physical Parisian scale)
    _add_inward_cylinder(
        radius=ring_cfg["inner_radius"],
        z_bot=ring_cfg["inner_y_bot"],
        z_top=ring_cfg["inner_y_top"],
        segs=64,
        u_repeats=9.0,
        u_offset=0.0,
    )
    # Outer tier (R=178m, y=-4.5..38.5m, 11 tiles phase-shifted so taller Paris roofs interlock behind inner chimneys!)
    _add_inward_cylinder(
        radius=ring_cfg["outer_radius"],
        z_bot=ring_cfg["outer_y_bot"],
        z_top=ring_cfg["outer_y_top"],
        segs=64,
        u_repeats=11.0,
        u_offset=0.37,
    )

    # Opaque horizontal skirt collar bridging inner->outer base at z=-2.2m (uses opaque bottom pixels v=0.02..0.06)
    segs = 64
    r_in = ring_cfg["inner_radius"] - 2.0
    r_out = ring_cfg["outer_radius"] + 2.0
    z_col = -2.2
    in_ring = [bm.verts.new((math.cos(2 * math.pi * i / segs) * r_in, math.sin(2 * math.pi * i / segs) * r_in, z_col)) for i in range(segs + 1)]
    out_ring = [bm.verts.new((math.cos(2 * math.pi * i / segs) * r_out, math.sin(2 * math.pi * i / segs) * r_out, z_col)) for i in range(segs + 1)]
    for i in range(segs):
        f = bm.faces.new((in_ring[i], out_ring[i], out_ring[i + 1], in_ring[i + 1]))
        f.material_index = 0
        f.smooth = False
        for loop, uv in zip(f.loops, ((0.0, 0.02), (1.0, 0.02), (1.0, 0.06), (0.0, 0.06))):
            loop[uv0].uv = uv
            loop[uv1].uv = uv

    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.normal_update()

    mesh = bpy.data.meshes.new("skyline_horizon_ring_noShadow_Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.validate(clean_customdata=False)
    mesh.update()

    mat = bpy.data.materials.new("ParisHorizonSkylineRing_Mat")
    _configure_alpha_mask_material(mat, pano_png, alpha_threshold=0.45, double_sided=False, roughness=0.92)
    mesh.materials.append(mat)

    ring_obj = bpy.data.objects.new("skyline_horizon_ring_noShadow", mesh)
    bpy.context.scene.collection.objects.link(ring_obj)
    tris = count_mesh_triangles(ring_obj)

    return {
        "id": "skyline_horizon_ring",
        "zone": "skyline",
        "objects": [ring_obj],
        "mask_path": None,
        "uv": {"object": ring_obj.name, "uv0": "UVMap", "uv1": "UVMap_AO", "uv_count": 2},
        "polyhaven": {
            "asset_id": PH_LIMESTONE_ID,
            "name": "Sandstone Blocks 08 + Paris Ortho Skyline Panorama",
            "url": f"https://polyhaven.com/a/{PH_LIMESTONE_ID}",
            "license": "CC0",
        },
        "bake": {
            "mode": "ortho_panorama",
            "resolution": 2048,
            "bake_seconds": 0.0,
            "gpu_backend": "OPTIX",
            "pano_png": str(pano_png),
        },
        "lods": {
            "triangles": {"LOD0": tris, "LOD1": tris, "LOD2": tris},
            "ratios_actual": {"LOD1": 1.0, "LOD2": 1.0},
        },
        "impostor": {"png": str(pano_png), "size": [2048, 512]},
        "preview_png": str(pano_png),
        "blend_path": None,
        "world_bounds": {
            "min": [-ring_cfg["outer_radius"], ring_cfg["outer_y_bot"], -ring_cfg["outer_radius"]],
            "max": [ring_cfg["outer_radius"], ring_cfg["outer_y_top"], ring_cfg["outer_radius"]],
            "colliders": [],
        },
        "manifest_meta": {
            "name": "360° Distant Paris Haussmann Skyline Horizon Ring",
            "mapId": "notre_dame",
            "position": [0.0, 0.0, 0.0],
            "rotation": [0.0, 0.0, 0.0],
            "scale": 1,
            "alignToGround": False,
            "centerXZ": False,
            "castShadow": False,
            "receiveShadow": False,
            "billboard": False,
            "envMapIntensity": 0.85,
            "replacesProceduralIds": [],
            "lodDistances": None,
            "source": f"https://polyhaven.com/a/{PH_LIMESTONE_ID}",
            "license": "CC0",
        },
    }


# ---------------------------------------------------------------------------
# High-Detail Procedural Eiffel Tower Mesh + 512x1024 Silhouette Card
# ---------------------------------------------------------------------------

def _eiffel_half_width(z_norm: float) -> float:
    """Authentic Gustave Eiffel exponential silhouette curve (z_norm in [0..1] -> half-width in meters at 100m scale)."""
    # Real tower: base 125m / 330m = 0.379 width -> half-width 19.0m at 100m scale!
    # 1st deck (z=0.175): half-width 11.4m; 2nd deck (z=0.355): half-width 6.3m; 3rd deck (z=0.85): half-width 1.65m
    if z_norm <= 0.36:
        t = z_norm / 0.36
        return 19.2 * ((1.0 - t) ** 1.48) + 6.2 * (1.0 - (1.0 - t) ** 1.48)
    if z_norm <= 0.86:
        t = (z_norm - 0.36) / 0.50
        return 6.2 * math.exp(-2.62 * t) + 1.20 * (1.0 - math.exp(-2.62 * t))
    return 1.55


def _eiffel_leg_inner_offset(z_norm: float) -> float:
    """Smooth continuous inner leg curve separating the 4 sweeping legs up to the 2nd deck (zero kink!)."""
    if z_norm >= 0.355:
        return 1.65
    t = z_norm / 0.355
    s = (1.0 - t) ** 1.48
    return 12.6 * s + 1.65 * (1.0 - s)


def _add_truss_beam(bm: bmesh.types.BMesh, p0: Vector, p1: Vector, radius: float, mat_idx: int = 0) -> None:
    """Add a 4-sided forged wrought-iron girder from ``p0`` to ``p1``."""
    axis = p1 - p0
    length = axis.length
    if length < 1e-4:
        return
    t = axis / length
    ref = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.9 else Vector((1.0, 0.0, 0.0))
    u = t.cross(ref).normalized() * radius
    v = t.cross(u).normalized() * radius
    r0 = [bm.verts.new(p0 + u + v), bm.verts.new(p0 - u + v), bm.verts.new(p0 - u - v), bm.verts.new(p0 + u - v)]
    r1 = [bm.verts.new(p1 + u + v), bm.verts.new(p1 - u + v), bm.verts.new(p1 - u - v), bm.verts.new(p1 + u - v)]
    for i in range(4):
        j = (i + 1) % 4
        try:
            f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass
    for cap in (list(reversed(r0)), r1):
        try:
            f = bm.faces.new(cap)
            f.material_index = mat_idx
            f.smooth = False
        except ValueError:
            pass


def _build_procedural_eiffel_tower_object() -> tuple[bpy.types.Object, bpy.types.Material]:
    """Build a crisp high-detail procedural Eiffel Tower mesh (100m reference height) for ortho silhouette rendering."""
    bm = bmesh.new()
    H = 100.0

    # 1. Four Curved Iron Lattice Legs (z = 0 .. 35.5m) with open X-bracing!
    leg_levels = [0.0, 0.045, 0.09, 0.135, 0.175, 0.22, 0.265, 0.31, 0.355]
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            # Each leg is a 4-chord curved tapered lattice box (outer corner + inner corner)
            rings = []
            for zn in leg_levels:
                z = zn * H
                ho = _eiffel_half_width(zn)
                hi = min(_eiffel_leg_inner_offset(zn), ho - 2.4)
                c_oo = Vector((sx * ho, sy * ho, z))
                c_oi = Vector((sx * ho, sy * hi, z))
                c_io = Vector((sx * hi, sy * ho, z))
                c_ii = Vector((sx * hi, sy * hi, z))
                rings.append((c_oo, c_oi, c_ii, c_io))

            for li in range(len(rings) - 1):
                r0 = rings[li]
                r1 = rings[li + 1]
                rad_main = 0.50 if li < 4 else 0.42
                rad_brace = 0.22 if li < 4 else 0.19
                for ci in range(4):
                    _add_truss_beam(bm, r0[ci], r1[ci], rad_main)
                    cj = (ci + 1) % 4
                    # Horizontal tie & X-bracing diagonals on every face of the leg!
                    _add_truss_beam(bm, r0[ci], r0[cj], rad_brace)
                    _add_truss_beam(bm, r0[ci], r1[cj], rad_brace * 0.88)
                    _add_truss_beam(bm, r0[cj], r1[ci], rad_brace * 0.88)

    # 2. Iconic 4 Decorative Semicircular Base Arches springing cleanly between the inner legs beneath 1st Deck
    arch_z0 = 8.4
    arch_r = 7.8
    arch_span = 8.6  # Fits strictly between inner legs at z=8.4m (hi ~ 8.6m) with zero poke-through!
    n_aseg = 14
    for face_idx in range(4):
        ang_f = face_idx * math.pi * 0.5
        cf, sf = math.cos(ang_f), math.sin(ang_f)
        n_v = Vector((cf, sf, 0.0))
        t_v = Vector((-sf, cf, 0.0))
        pts_in = []
        pts_out = []
        for k in range(n_aseg + 1):
            a = math.pi * (1.0 - k / n_aseg)
            u = math.cos(a) * arch_span
            z_in = arch_z0 + math.sin(a) * arch_r
            z_out = min(16.9, z_in + 1.25)
            d_loc = _eiffel_half_width(z_in / H) - 0.15
            pts_in.append(n_v * d_loc + t_v * u + Vector((0, 0, z_in)))
            pts_out.append(n_v * (d_loc - 0.25) + t_v * u + Vector((0, 0, z_out)))
        for k in range(n_aseg):
            _add_truss_beam(bm, pts_in[k], pts_in[k + 1], 0.34)
            _add_truss_beam(bm, pts_out[k], pts_out[k + 1], 0.26)
            _add_truss_beam(bm, pts_in[k], pts_out[k], 0.20)
            _add_truss_beam(bm, pts_in[k], pts_out[k + 1], 0.16)

    # 3. Upper Sweeping Tapered Lattice Shaft (z = 35.5 .. 85.0m) with crisp X-truss bays
    shaft_levels = [0.355, 0.41, 0.47, 0.53, 0.59, 0.65, 0.71, 0.77, 0.82, 0.855]
    s_rings = []
    for zn in shaft_levels:
        z = zn * H
        hw = _eiffel_half_width(zn)
        s_rings.append([
            Vector((-hw, -hw, z)),
            Vector((hw, -hw, z)),
            Vector((hw, hw, z)),
            Vector((-hw, hw, z)),
        ])
    for li in range(len(s_rings) - 1):
        r0 = s_rings[li]
        r1 = s_rings[li + 1]
        rad_m = 0.40 - li * 0.018
        rad_b = 0.22 - li * 0.008
        for ci in range(4):
            cj = (ci + 1) % 4
            _add_truss_beam(bm, r0[ci], r1[ci], rad_m)
            _add_truss_beam(bm, r0[ci], r0[cj], rad_b)
            _add_truss_beam(bm, r0[ci], r1[cj], rad_b * 0.90)
            _add_truss_beam(bm, r0[cj], r1[ci], rad_b * 0.90)

    # 4. Three Authentic Observation Decks (1st @ 17.5m, 2nd @ 35.5m, 3rd Summit @ 85.5..92.0m)
    def _add_deck_box(z_bot: float, z_top: float, hw_bot: float, hw_top: float):
        v0 = [
            bm.verts.new((-hw_bot, -hw_bot, z_bot)),
            bm.verts.new((hw_bot, -hw_bot, z_bot)),
            bm.verts.new((hw_bot, hw_bot, z_bot)),
            bm.verts.new((-hw_bot, hw_bot, z_bot)),
        ]
        v1 = [
            bm.verts.new((-hw_top, -hw_top, z_top)),
            bm.verts.new((hw_top, -hw_top, z_top)),
            bm.verts.new((hw_top, hw_top, z_top)),
            bm.verts.new((-hw_top, hw_top, z_top)),
        ]
        for i in range(4):
            j = (i + 1) % 4
            bm.faces.new((v0[i], v0[j], v1[j], v1[i])).material_index = 0
        bm.faces.new(list(reversed(v0))).material_index = 0
        bm.faces.new(v1).material_index = 0

    # 1st Deck (broad deep frieze + overhanging gallery + upper parapet)
    _add_deck_box(16.6, 18.2, 11.4, 12.6)
    _add_deck_box(18.2, 19.3, 12.9, 12.9)
    # Decorative vertical arcade pillars around 1st deck frieze
    for side in (-1, 1):
        for u in np.linspace(-11.8, 11.8, 11):
            _add_truss_beam(bm, Vector((float(u), side * 12.6, 16.5)), Vector((float(u), side * 12.9, 19.3)), 0.24)
            _add_truss_beam(bm, Vector((side * 12.6, float(u), 16.5)), Vector((side * 12.9, float(u), 19.3)), 0.24)

    # 2nd Deck (double-tiered Parisian observation deck)
    _add_deck_box(34.6, 36.2, 6.4, 7.6)
    _add_deck_box(36.2, 37.5, 7.8, 7.8)
    _add_deck_box(37.5, 38.4, 6.8, 6.4)

    # 3rd Summit Observation Platform + Belvedere Lantern Cupola (84.8..92.2m)
    _add_deck_box(84.8, 86.4, 2.0, 3.15)
    _add_deck_box(86.4, 88.2, 3.25, 3.25)
    _add_deck_box(88.2, 89.8, 2.55, 2.25)
    _add_cylinder_z(bm, Vector((0, 0, 0)), 89.8, 91.6, 1.65, 1.35, 12, 0, True, True)
    _add_cylinder_z(bm, Vector((0, 0, 0)), 91.6, 92.8, 1.35, 0.55, 12, 0, True, True)

    # 5. Iconic Radio Broadcast Spire / Antenna (92.8 .. 100.0m)
    _add_cylinder_z(bm, Vector((0, 0, 0)), 92.8, 96.4, 0.36, 0.22, 8, 0, True, True)
    _add_cylinder_z(bm, Vector((0, 0, 0)), 96.4, 100.0, 0.20, 0.08, 8, 0, True, True)

    mesh = _finalize_bmesh_to_mesh(bm, "_TmpEiffel3D_Mesh")
    obj = bpy.data.objects.new("_TmpEiffel3D", mesh)
    bpy.context.scene.collection.objects.link(obj)

    # Authentic "Brun Tour Eiffel" bronze-iron silhouette material
    mat = bpy.data.materials.new("_TmpEiffelIron_Mat")
    nt = mat.node_tree
    nt.nodes.clear()
    out_n = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    r, g, b = hex_to_linear_rgb("#3e322a")
    bsdf.inputs["Base Color"].default_value = (r, g, b, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.62
    bsdf.inputs["Roughness"].default_value = 0.44
    nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])
    mesh.materials.append(mat)
    return obj, mat


def _build_eiffel_impostor_asset(layout_cfg: dict, render_preview: bool = True) -> dict:
    """Build procedural Eiffel Tower, render crisp 512x1024 ortho RGBA silhouette card, map to 2-tri oriented quad."""
    eiffel_cfg = layout_cfg["eiffel"]
    card_png = BAKE_DIR / "skyline_eiffel_impostor_card.png"
    preview_png = PREVIEW_DIR / "eiffel_impostor_preview.png"
    card_png.parent.mkdir(parents=True, exist_ok=True)
    preview_png.parent.mkdir(parents=True, exist_ok=True)

    tower_obj, tower_mat = _build_procedural_eiffel_tower_object()
    tower_mesh = tower_obj.data

    scene = bpy.context.scene
    prev_hide = {o: o.hide_render for o in bpy.data.objects}
    prev_cam = scene.camera
    prev_rx, prev_ry = scene.render.resolution_x, scene.render.resolution_y
    prev_transp = scene.render.film_transparent
    prev_fp = scene.render.filepath

    for o in bpy.data.objects:
        o.hide_render = o != tower_obj

    # Ortho camera capturing 52m wide x 104m tall (exact 1:2 aspect = 512x1024!)
    cam_data = bpy.data.cameras.new("_TmpEiffelOrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = 104.0  # In Blender, ortho_scale applies to largest sensor dimension (Y=1024 -> 104m tall, X=512 -> 52m wide!)
    cam_data.sensor_fit = "AUTO"
    cam_data.clip_start = 0.5
    cam_data.clip_end = 300.0
    cam_obj = bpy.data.objects.new("_TmpEiffelOrthoCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = (0.0, -90.0, 50.5)
    cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)

    # Golden Hour backlit/rim sun lighting so iron lattice catches subtle bronze highlights!
    key_d = bpy.data.lights.new("_EiffelSunKey", type="SUN")
    key_d.energy = 3.8
    key_d.color = (1.0, 0.80, 0.54)
    key_o = bpy.data.objects.new("_EiffelSunKey", key_d)
    scene.collection.objects.link(key_o)
    key_o.rotation_euler = (math.radians(74.0), math.radians(12.0), math.radians(-52.0))

    fill_d = bpy.data.lights.new("_EiffelSkyFill", type="SUN")
    fill_d.energy = 1.2
    fill_d.color = (0.72, 0.82, 0.96)
    fill_o = bpy.data.objects.new("_EiffelSkyFill", fill_d)
    scene.collection.objects.link(fill_o)
    fill_o.rotation_euler = (math.radians(60.0), math.radians(-10.0), math.radians(135.0))

    try:
        configure_cycles_gpu(scene=scene, samples=48, use_denoising=True)
        scene.camera = cam_obj
        scene.render.resolution_x = 512
        scene.render.resolution_y = 1024
        scene.render.resolution_percentage = 100
        scene.render.film_transparent = True
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGBA"
        scene.render.filepath = str(card_png)
        bpy.ops.render.render(write_still=True)

        # Render crisp 1024x1024 presentation preview sheet (Left: Golden Hour sky backdrop; Right: pure alpha silhouette)
        if render_preview:
            im = bpy.data.images.load(str(card_png), check_existing=False)
            buf = np.empty(512 * 1024 * 4, dtype=np.float32)
            im.pixels.foreach_get(buf)
            bpy.data.images.remove(im)
            card_rgba = buf.reshape((1024, 512, 4))

            # Build Golden Hour Paris sky gradient (bottom-up Y: 0=warm apricot horizon, 1023=cobalt dusk sky)
            yy = np.linspace(0.0, 1.0, 1024, dtype=np.float32)[:, None]
            sky = np.zeros((1024, 512, 3), dtype=np.float32)
            sky[:, :, 0] = 0.86 * (1.0 - yy) + 0.24 * yy
            sky[:, :, 1] = 0.60 * (1.0 - yy) + 0.36 * yy
            sky[:, :, 2] = 0.44 * (1.0 - yy) + 0.58 * yy

            a = card_rgba[:, :, 3:4]
            left_rgb = card_rgba[:, :, :3] * a + sky * (1.0 - a)

            # Right panel: high-contrast silhouette inspection against clean paper-white backdrop
            right_rgb = card_rgba[:, :, :3] * a + np.full((1024, 512, 3), 0.94, dtype=np.float32) * (1.0 - a)

            sheet = np.ones((1024, 1024, 4), dtype=np.float32)
            sheet[:, :512, :3] = np.clip(left_rgb, 0.0, 1.0)
            sheet[:, 512:, :3] = np.clip(right_rgb, 0.0, 1.0)
            sheet[:, 511:513, :3] = 0.12

            p_img = bpy.data.images.new("_EiffelPreviewSheet", width=1024, height=1024, alpha=False, float_buffer=False)
            p_img.colorspace_settings.name = "Non-Color"
            p_img.pixels.foreach_set(sheet.ravel())
            p_img.filepath_raw = str(preview_png)
            p_img.file_format = "PNG"
            p_img.save()
            bpy.data.images.remove(p_img)
    finally:
        scene.camera = prev_cam
        scene.render.resolution_x = prev_rx
        scene.render.resolution_y = prev_ry
        scene.render.film_transparent = prev_transp
        scene.render.filepath = prev_fp
        for o in (tower_obj, cam_obj, key_o, fill_o):
            bpy.data.objects.remove(o, do_unlink=True)
        if tower_mesh is not None and tower_mesh.users == 0:
            bpy.data.meshes.remove(tower_mesh)
        bpy.data.materials.remove(tower_mat)
        bpy.data.cameras.remove(cam_data)
        bpy.data.lights.remove(key_d)
        bpy.data.lights.remove(fill_d)
        for o, hr in prev_hide.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass

    # Build 2-tri oriented silhouette quad facing Notre-Dame / Parvis (0, 0, 24) from [-195, -1, 135]!
    pos_t = eiffel_cfg["position"]
    tgt_t = eiffel_cfg["target"]
    dir_t = (tgt_t[0] - pos_t[0], 0.0, tgt_t[2] - pos_t[2])
    dir_b = Vector(three_to_blender(dir_t)).normalized()  # Outward face normal in Blender (+Z up)
    right_b = Vector((0.0, 0.0, 1.0)).cross(dir_b).normalized()

    card_h = float(eiffel_cfg["height"])  # ~105m
    card_w = card_h * 0.50                # 52.5m (exact 1:2 aspect matching 512x1024!)

    bm = bmesh.new()
    v0 = bm.verts.new(-right_b * (card_w * 0.5) + Vector((0.0, 0.0, 0.0)))
    v1 = bm.verts.new(right_b * (card_w * 0.5) + Vector((0.0, 0.0, 0.0)))
    v2 = bm.verts.new(right_b * (card_w * 0.5) + Vector((0.0, 0.0, card_h)))
    v3 = bm.verts.new(-right_b * (card_w * 0.5) + Vector((0.0, 0.0, card_h)))
    face = bm.faces.new((v0, v1, v2, v3))
    face.material_index = 0
    face.smooth = False
    uv0 = bm.loops.layers.uv.new("UVMap")
    uv1 = bm.loops.layers.uv.new("UVMap_AO")
    for loop, uv in zip(face.loops, ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))):
        loop[uv0].uv = uv
        loop[uv1].uv = uv
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.normal_update()

    card_mesh = bpy.data.meshes.new("skyline_eiffel_impostor_noShadow_Mesh")
    bm.to_mesh(card_mesh)
    bm.free()
    card_mesh.validate(clean_customdata=False)
    card_mesh.update()

    card_mat = bpy.data.materials.new("EiffelTowerImpostor_Mat")
    _configure_alpha_mask_material(card_mat, card_png, alpha_threshold=0.26, double_sided=True, roughness=0.72)
    card_mesh.materials.append(card_mat)

    card_obj = bpy.data.objects.new("skyline_eiffel_impostor_noShadow", card_mesh)
    bpy.context.scene.collection.objects.link(card_obj)

    return {
        "id": "skyline_eiffel_impostor",
        "zone": "skyline",
        "objects": [card_obj],
        "mask_path": None,
        "uv": {"object": card_obj.name, "uv0": "UVMap", "uv1": "UVMap_AO", "uv_count": 2},
        "polyhaven": {
            "asset_id": PH_IRON_ID,
            "name": "Procedural Eiffel Tower Silhouette Card (512x1024)",
            "url": f"https://polyhaven.com/a/{PH_IRON_ID}",
            "license": "CC0",
        },
        "bake": {
            "mode": "ortho_impostor",
            "resolution": 1024,
            "bake_seconds": 0.0,
            "gpu_backend": "OPTIX",
            "card_png": str(card_png),
        },
        "lods": {
            "triangles": {"LOD0": 2, "LOD1": 2, "LOD2": 2},
            "ratios_actual": {"LOD1": 1.0, "LOD2": 1.0},
        },
        "impostor": {"png": str(card_png), "size": [512, 1024]},
        "preview_png": str(preview_png) if render_preview else None,
        "blend_path": None,
        "world_bounds": {
            "min": [pos_t[0] - card_w * 0.5, pos_t[1], pos_t[2] - card_w * 0.5],
            "max": [pos_t[0] + card_w * 0.5, pos_t[1] + card_h, pos_t[2] + card_w * 0.5],
            "colliders": [],
        },
        "manifest_meta": {
            "name": "Eiffel Tower Distant Horizon Silhouette Card (Tour Eiffel)",
            "mapId": "notre_dame",
            "position": list(pos_t),
            "rotation": [0.0, 0.0, 0.0],
            "scale": 1,
            "alignToGround": False,
            "centerXZ": False,
            "castShadow": False,
            "receiveShadow": False,
            "billboard": False,
            "envMapIntensity": 0.80,
            "replacesProceduralIds": [],
            "lodDistances": None,
            "source": "Procedural Blender 5.3.1 Eiffel Tower Ortho Silhouette",
            "license": "CC0",
        },
    }


# ---------------------------------------------------------------------------
# Multi-Angle Cycles OPTIX Architectural Presentation Preview
# ---------------------------------------------------------------------------

def _look_at_euler(cam_pos: Vector, target: Vector):
    return (target - cam_pos).normalized().to_track_quat("-Z", "Y").to_euler()


def _render_haussmann_preview_sheet(
    south_block_obj: bpy.types.Object,
    out_png: Path,
    samples: int = 44,
) -> Path:
    """Render a crisp 1280x960 Cycles OPTIX 3-panel architectural showcase of the Haussmann district:
    - Left (720x960): Hero 3/4 street-level shot of a 45° chamfered corner Haussmann building (pan coupé)
      showing arched shopfronts, 2nd & 5th floor continuous balconies, recessed windows, shutters, Mansard & chimneys!
    - Top-right (560x480): Wide Parisian boulevard elevation of ``skyline_block_south`` framing the Pont avenue!
    - Bottom-right (560x480): Architectural detail close-up of 2nd-floor wrought-iron balcony, corbels, recessed
      windows, louvered shutters, stone sills & baked weathering!
    """
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene

    prev_hide = {o: o.hide_render for o in bpy.data.objects}
    prev_cam = scene.camera
    prev_world = scene.world
    prev_rx, prev_ry = scene.render.resolution_x, scene.render.resolution_y
    prev_transp = scene.render.film_transparent

    for o in bpy.data.objects:
        o.hide_render = o != south_block_obj

    created_objs = []
    created_data = []

    # Parisian cobbled boulevard ground plane
    bpy.ops.mesh.primitive_plane_add(size=240.0, location=(0.0, 0.0, 0.0))
    ground = bpy.context.active_object
    ground.name = "_PrevHaussGround"
    g_mat = bpy.data.materials.new("_PrevHaussGroundMat")
    nt_g = g_mat.node_tree
    nt_g.nodes.clear()
    out_g = nt_g.nodes.new("ShaderNodeOutputMaterial")
    bsdf_g = nt_g.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf_g.inputs["Base Color"].default_value = (0.19, 0.18, 0.165, 1.0)
    bsdf_g.inputs["Roughness"].default_value = 0.78
    nt_g.links.new(bsdf_g.outputs["BSDF"], out_g.inputs["Surface"])
    ground.data.materials.append(g_mat)
    created_objs.append(ground)

    # Parisian Golden Hour sky world
    pw = bpy.data.worlds.new("_PrevHaussWorld")
    nt_w = pw.node_tree
    nt_w.nodes.clear()
    out_w = nt_w.nodes.new("ShaderNodeOutputWorld")
    bg_w = nt_w.nodes.new("ShaderNodeBackground")
    tc = nt_w.nodes.new("ShaderNodeTexCoord")
    sep = nt_w.nodes.new("ShaderNodeSeparateXYZ")
    ramp = nt_w.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = (0.72, 0.48, 0.34, 1.0)
    ramp.color_ramp.elements[1].position = 0.42
    ramp.color_ramp.elements[1].color = (0.18, 0.28, 0.48, 1.0)
    nt_w.links.new(tc.outputs["Generated"], sep.inputs["Vector"])
    nt_w.links.new(sep.outputs["Z"], ramp.inputs["Fac"])
    nt_w.links.new(ramp.outputs["Color"], bg_w.inputs["Color"])
    bg_w.inputs["Strength"].default_value = 1.15
    nt_w.links.new(bg_w.outputs["Background"], out_w.inputs["Surface"])
    scene.world = pw

    # Warm raking Golden Hour sun grazing the North-facing front facade (+Y in Blender local space!)
    sun_d = bpy.data.lights.new("_PrevHaussSun", type="SUN")
    sun_d.energy = 4.6
    sun_d.color = (1.0, 0.78, 0.54)
    if hasattr(sun_d, "angle"):
        sun_d.angle = math.radians(1.8)
    sun_o = bpy.data.objects.new("_PrevHaussSun", sun_d)
    scene.collection.objects.link(sun_o)
    # Light coming from front-west-above (+Y, -X -> shines onto +Y front facade AND 45° chamfer corner!)
    sun_o.rotation_euler = (math.radians(-68.0), math.radians(12.0), math.radians(38.0))
    created_objs.append(sun_o)
    created_data.append(sun_d)

    fill_d = bpy.data.lights.new("_PrevHaussFill", type="SUN")
    fill_d.energy = 1.15
    fill_d.color = (0.72, 0.84, 1.0)
    fill_o = bpy.data.objects.new("_PrevHaussFill", fill_d)
    scene.collection.objects.link(fill_o)
    fill_o.rotation_euler = (math.radians(-58.0), math.radians(-10.0), math.radians(-130.0))
    created_objs.append(fill_o)
    created_data.append(fill_d)

    cam_d = bpy.data.cameras.new("_PrevHaussCam")
    cam_d.clip_end = 500.0
    cam_o = bpy.data.objects.new("_PrevHaussCam", cam_d)
    scene.collection.objects.link(cam_o)
    created_objs.append(cam_o)
    created_data.append(cam_d)
    scene.camera = cam_o

    configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.resolution_percentage = 100

    # Note: south_block_obj local coordinates:
    # Front facade at y = +7.5 (facing +Y!), East wing x in [+10.5, +64.0], West wing x in [-64.0, -10.5].
    # East wing's avenue chamfer corner is right at (x = +10.5..+13.25, y = +4.75..+7.5)!
    tmp_hero = out_png.parent / "_tmp_hauss_hero.png"
    tmp_wide = out_png.parent / "_tmp_hauss_wide.png"
    tmp_detail = out_png.parent / "_tmp_hauss_detail.png"

    shots = [
        # Left panel (720x960): Dramatic street-level 3/4 view of the 45° chamfered corner at x=+10.5, y=+7.5!
        (tmp_hero, 720, 960, 32.0, Vector((-4.5, 29.0, 5.8)), Vector((17.5, 5.5, 11.4))),
        # Top-right (560x480): Wide boulevard elevation framing the 21m Pont avenue + both chamfered wings!
        (tmp_wide, 560, 480, 28.0, Vector((-2.0, 62.0, 12.5)), Vector((0.0, 6.0, 10.5))),
        # Bottom-right (560x480): Macro close-up of 2nd-floor balcony, corbels, 20cm window recess, shutters & arch!
        (tmp_detail, 560, 480, 48.0, Vector((14.5, 20.5, 6.4)), Vector((20.5, 7.2, 6.8))),
    ]

    try:
        for path, w, h, lens, cpos, tgt in shots:
            cam_d.lens = lens
            cam_o.location = cpos
            cam_o.rotation_euler = _look_at_euler(cpos, tgt)
            scene.render.resolution_x = w
            scene.render.resolution_y = h
            scene.render.filepath = str(path)
            bpy.ops.render.render(write_still=True)

        def _load(p: Path, w: int, h: int) -> np.ndarray:
            im = bpy.data.images.load(str(p), check_existing=False)
            arr = np.empty(w * h * 4, dtype=np.float32)
            im.pixels.foreach_get(arr)
            bpy.data.images.remove(im)
            return arr.reshape((h, w, 4))

        im_hero = _load(tmp_hero, 720, 960)
        im_wide = _load(tmp_wide, 560, 480)
        im_detail = _load(tmp_detail, 560, 480)

        canvas = np.ones((960, 1280, 4), dtype=np.float32)
        canvas[:, :720, :] = im_hero
        canvas[0:480, 720:1280, :] = im_detail
        canvas[480:960, 720:1280, :] = im_wide

        div = np.array([0.08, 0.09, 0.10, 1.0], dtype=np.float32)
        canvas[:, 719:721, :] = div
        canvas[479:481, 720:1280, :] = div

        comp = bpy.data.images.new("_HaussPreviewComp", width=1280, height=960, alpha=False, float_buffer=False)
        comp.colorspace_settings.name = "Non-Color"
        comp.pixels.foreach_set(canvas.ravel())
        comp.filepath_raw = str(out_png)
        comp.file_format = "PNG"
        comp.save()
        bpy.data.images.remove(comp)
    finally:
        for tmp in (tmp_hero, tmp_wide, tmp_detail):
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass
        scene.camera = prev_cam
        scene.world = prev_world
        scene.render.resolution_x = prev_rx
        scene.render.resolution_y = prev_ry
        scene.render.film_transparent = prev_transp
        for o in created_objs:
            if o.name in bpy.data.objects:
                bpy.data.objects.remove(o, do_unlink=True)
        bpy.data.materials.remove(g_mat)
        bpy.data.worlds.remove(pw)
        for o, hr in prev_hide.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass

    return out_png


# ---------------------------------------------------------------------------
# Cohesive Street Block Assembly
# ---------------------------------------------------------------------------

def _build_street_block_asset(
    block_id: str,
    cfg: dict,
    bake_resolution: int | None = None,
) -> tuple[dict, list[bpy.types.Material]]:
    """Build one cohesive Haussmann street block with dual UVs, Cycles scene AO+weathering bake, LOD0/1/2 & COL_."""
    anchor = tuple(float(c) for c in cfg["anchor"])
    ax, ay, az = anchor
    depth = float(cfg["depth"])
    bm = bmesh.new()

    colliders: list[bpy.types.Object] = []
    collider_bounds: list[dict] = []
    wing_summaries = []

    if block_id == "skyline_block_north":
        # Front facade at world z = front_z (-69.0), facing South (+Z Three.js = -Y Blender!)
        # Looking at front facade from inside the Parvis (facing -Z): left is -X, right is +X -> right=(1,0,0), out=(0,-1,0)
        x_min, x_max = float(cfg["x_min"]), float(cfg["x_max"])
        front_z, back_z = float(cfg["front_z"]), float(cfg["back_z"])
        origin_b = Vector(three_to_blender(x_min - ax, 0.0, front_z - az))
        w_frame = FacadeFrame(origin_b, Vector((1.0, 0.0, 0.0)), Vector((0.0, -1.0, 0.0)))
        ws = _add_wing_footprint_shell(bm, w_frame, x_max - x_min, depth, cfg["seeds"], True, True)
        wing_summaries.append(ws)
        c_min = (x_min - 0.35, -2.6, back_z - 0.35)
        c_max = (x_max + 0.35, ws["max_z"], front_z + 0.65)
        colliders.append(_create_box_collider(f"COL_{block_id}", c_min, c_max, anchor))
        collider_bounds.append({"name": f"COL_{block_id}", "min": list(c_min), "max": list(c_max)})
        world_min, world_max = c_min, c_max

    elif block_id == "skyline_block_west":
        # Front facade at world x = front_x (-59.5), facing East (+X Three.js = +X Blender!)
        # Facing front facade from East (looking -X): left is South (+Z Three.js = -Y Blender), right is North (-Z = +Y Blender)!
        front_x, back_x = float(cfg["front_x"]), float(cfg["back_x"])
        z_min, z_max = float(cfg["z_min"]), float(cfg["z_max"])
        origin_b = Vector(three_to_blender(front_x - ax, 0.0, z_max - az))
        w_frame = FacadeFrame(origin_b, Vector((0.0, 1.0, 0.0)), Vector((1.0, 0.0, 0.0)))
        ws = _add_wing_footprint_shell(bm, w_frame, z_max - z_min, depth, cfg["seeds"], True, True)
        wing_summaries.append(ws)
        c_min = (back_x - 0.35, -2.6, z_min - 0.30)
        c_max = (front_x + 0.65, ws["max_z"], z_max + 0.30)  # z_max+0.30 = 41.80 < 42.20 North Quay!
        colliders.append(_create_box_collider(f"COL_{block_id}", c_min, c_max, anchor))
        collider_bounds.append({"name": f"COL_{block_id}", "min": list(c_min), "max": list(c_max)})
        world_min, world_max = c_min, c_max

    elif block_id == "skyline_block_east":
        # Front facade at world x = front_x (+59.5), facing West (-X Three.js = -X Blender!)
        # Facing front facade from West (looking +X): left is North (-Z = +Y Blender), right is South (+Z = -Y Blender)!
        front_x, back_x = float(cfg["front_x"]), float(cfg["back_x"])
        z_min, z_max = float(cfg["z_min"]), float(cfg["z_max"])
        origin_b = Vector(three_to_blender(front_x - ax, 0.0, z_min - az))
        w_frame = FacadeFrame(origin_b, Vector((0.0, -1.0, 0.0)), Vector((-1.0, 0.0, 0.0)))
        ws = _add_wing_footprint_shell(bm, w_frame, z_max - z_min, depth, cfg["seeds"], True, True)
        wing_summaries.append(ws)
        c_min = (front_x - 0.65, -2.6, z_min - 0.30)
        c_max = (back_x + 0.35, ws["max_z"], z_max + 0.30)  # z_max+0.30 = 41.80 < 42.20 North Quay!
        colliders.append(_create_box_collider(f"COL_{block_id}", c_min, c_max, anchor))
        collider_bounds.append({"name": f"COL_{block_id}", "min": list(c_min), "max": list(c_max)})
        world_min, world_max = c_min, c_max

    elif block_id == "skyline_block_south":
        # Front facade at world z = front_z (+89.5), facing North (-Z Three.js = +Y Blender!)
        # Facing front facade from North (looking +Z): left is +X, right is -X -> right=(-1,0,0), out=(0,1,0)
        front_z, back_z = float(cfg["front_z"]), float(cfg["back_z"])
        max_h = 0.0
        for wi, wing in enumerate(cfg["wings"]):
            wx0, wx1 = float(wing["x_min"]), float(wing["x_max"])
            # Start at +X end (left when facing South) and sweep toward -X (right)
            origin_b = Vector(three_to_blender(wx1 - ax, 0.0, front_z - az))
            w_frame = FacadeFrame(origin_b, Vector((-1.0, 0.0, 0.0)), Vector((0.0, 1.0, 0.0)))
            ws = _add_wing_footprint_shell(bm, w_frame, wx1 - wx0, depth, wing["seeds"], True, True)
            wing_summaries.append(ws)
            max_h = max(max_h, ws["max_z"])
            tag = "W" if wi == 0 else "E"
            c_min = (wx0 - 0.35, -2.6, front_z - 0.65)
            c_max = (wx1 + 0.35, ws["max_z"], back_z + 0.35)
            colliders.append(_create_box_collider(f"COL_{block_id}_{tag}", c_min, c_max, anchor))
            collider_bounds.append({"name": f"COL_{block_id}_{tag}", "min": list(c_min), "max": list(c_max)})
        world_min = (-float(cfg["outer_x"]) - 0.35, -2.6, front_z - 0.65)
        world_max = (float(cfg["outer_x"]) + 0.35, max_h, back_z + 0.35)
    else:
        raise ValueError(f"Unknown Haussmann block_id: {block_id!r}")

    mesh = _finalize_bmesh_to_mesh(bm, f"{block_id}_LOD0_Mesh")
    lod0_obj = bpy.data.objects.new(f"{block_id}_LOD0", mesh)
    bpy.context.scene.collection.objects.link(lod0_obj)
    lod0_obj.location = (0.0, 0.0, 0.0)

    # 5 shared PBR materials (<= 5 draw calls for entire cohesive street block!)
    mats, ph_metas = _create_block_material_set(block_id)
    for m in mats:
        lod0_obj.data.materials.append(m)

    # Dual UVs: UV0 = 3.0m physical meter scale (exact match to Poly Haven sandstone_blocks_08 3m x 3m!), UV1 = bake atlas
    uv_report = ensure_dual_uvs(
        lod0_obj,
        real_world_tile_m=3.0,
        ao_angle_limit_deg=66.0,
        ao_island_margin=0.015,
    )

    # Full-scene Cycles OPTIX AO + Curvature + Rising-Damp & Under-Sill Rain-Streak Weathering Bake on UV1
    BAKE_DIR.mkdir(parents=True, exist_ok=True)
    mask_path = BAKE_DIR / f"{block_id}_mask.png"
    res = int(bake_resolution) if bake_resolution is not None else 1024
    bake_report = _bake_haussmann_weathering_mask(
        lod0_obj,
        out_mask_path=mask_path,
        resolution=res,
        uv1_name="UVMap_AO",
        ao_samples=10,
        aux_samples=4,
        margin=6,
        target_material_indices=[MAT_LIMESTONE, MAT_ZINC_ROOF, MAT_WROUGHT_IRON, MAT_TERRACOTTA],
    )

    # Generate LOD0 / LOD1 (~40%) / LOD2 (~12%) preserving UV0 & UV1
    lod_report = generate_lods(lod0_obj, stem=block_id, ratios=(0.40, 0.12))

    export_objects = [lod_report["LOD0"], lod_report["LOD1"], lod_report["LOD2"]] + colliders

    asset_dict = {
        "id": block_id,
        "zone": "skyline",
        "objects": export_objects,
        "mask_path": Path(bake_report["mask_path"]),
        "uv": uv_report,
        "polyhaven": {
            "asset_id": ph_metas[0]["asset_id"],
            "name": ph_metas[0]["name"],
            "url": ph_metas[0]["url"],
            "license": "CC0",
            "all_assets": [
                {"asset_id": m["asset_id"], "name": m["name"], "url": m["url"]}
                for m in ph_metas
            ],
        },
        "bake": bake_report,
        "lods": {
            "triangles": lod_report["triangles"],
            "ratios_actual": lod_report["ratios_actual"],
        },
        "impostor": None,
        "preview_png": None,
        "blend_path": None,
        "world_bounds": {
            "min": [round(v, 3) for v in world_min],
            "max": [round(v, 3) for v in world_max],
            "colliders": collider_bounds,
        },
        "manifest_meta": {
            "name": cfg["name"],
            "mapId": "notre_dame",
            "position": [round(anchor[0], 3), round(anchor[1], 3), round(anchor[2], 3)],
            "rotation": [0.0, 0.0, 0.0],
            "scale": 1,
            "alignToGround": False,
            "centerXZ": False,
            "castShadow": True,
            "receiveShadow": True,
            "envMapIntensity": 0.95,
            "replacesProceduralIds": list(cfg["replacesProceduralIds"]),
            "lodDistances": [88, 138, 220],
            "source": ph_metas[0]["url"],
            "license": "CC0",
        },
    }
    return asset_dict, mats


# ---------------------------------------------------------------------------
# Public Builder Entrypoint for blender/build_all.py
# ---------------------------------------------------------------------------

def build_haussmann_district(
    bake_resolution: int | None = None,
    render_preview: bool = True,
    save_blend: bool = True,
    layout_path: Path = WORLD_LAYOUT_PATH,
) -> list[dict]:
    """Build all 6 Phase 4 Paris skyline assets for ``blender/build_all.py``:
    - ``skyline_block_north``
    - ``skyline_block_west``
    - ``skyline_block_east``
    - ``skyline_block_south``
    - ``skyline_horizon_ring`` (seamless 360° two-tier Paris skyline panorama)
    - ``skyline_eiffel_impostor`` (procedural Eiffel Tower 512x1024 silhouette card)

    Returns a list of build-asset dicts matching ``build_parisian_lamp``'s exact dict shape
    plus ``manifest_meta`` and ``world_bounds``.
    """
    raw_layout = load_world_layout(layout_path)
    layout_cfg = compute_district_layout(raw_layout)

    results: list[dict] = []
    block_order = [
        "skyline_block_north",
        "skyline_block_west",
        "skyline_block_east",
        "skyline_block_south",
    ]
    shared_mats_for_pano: list[bpy.types.Material] | None = None
    south_lod0_for_preview: bpy.types.Object | None = None

    for block_id in block_order:
        t0 = time.perf_counter()
        asset_dict, mats = _build_street_block_asset(
            block_id=block_id,
            cfg=layout_cfg["blocks"][block_id],
            bake_resolution=bake_resolution,
        )
        if shared_mats_for_pano is None:
            shared_mats_for_pano = mats
        if block_id == "skyline_block_south":
            south_lod0_for_preview = asset_dict["objects"][0]
        results.append(asset_dict)
        print(
            f"[haussmann] Built {block_id}: "
            f"LOD0/1/2={asset_dict['lods']['triangles']['LOD0']}/{asset_dict['lods']['triangles']['LOD1']}/{asset_dict['lods']['triangles']['LOD2']} tris | "
            f"bake={asset_dict['bake']['bake_seconds']}s @ {asset_dict['bake']['resolution']}px | "
            f"total={time.perf_counter() - t0:.2f}s"
        )

    # 5. Seamless 360° Multi-Tier Distant Paris Skyline Horizon Ring
    t_ring = time.perf_counter()
    assert shared_mats_for_pano is not None
    ring_asset = _build_horizon_ring_asset(layout_cfg, shared_mats_for_pano)
    results.append(ring_asset)
    print(f"[haussmann] Built skyline_horizon_ring: {ring_asset['lods']['triangles']['LOD0']} tris | {time.perf_counter() - t_ring:.2f}s")

    # 6. Eiffel Tower Distant Silhouette Card
    t_eiffel = time.perf_counter()
    eiffel_asset = _build_eiffel_impostor_asset(layout_cfg, render_preview=render_preview)
    results.append(eiffel_asset)
    print(f"[haussmann] Built skyline_eiffel_impostor: 2 tris @ {eiffel_asset['manifest_meta']['position']} | {time.perf_counter() - t_eiffel:.2f}s")

    # 7. Multi-Angle Cycles OPTIX Architectural Preview Sheet
    hauss_preview_png = None
    if render_preview and south_lod0_for_preview is not None:
        t_prev = time.perf_counter()
        hauss_preview_png = _render_haussmann_preview_sheet(
            south_lod0_for_preview,
            out_png=PREVIEW_DIR / "haussmann_preview.png",
            samples=44,
        )
        for item in results:
            if item["id"].startswith("skyline_block_"):
                item["preview_png"] = str(hauss_preview_png)
        print(f"[haussmann] Rendered preview: {hauss_preview_png} ({time.perf_counter() - t_prev:.2f}s)")

    # 8. Save intermediate working .blend in blender/work/
    blend_path = None
    if save_blend:
        blend_path = WORK_DIR / "haussmann_district.blend"
        blend_path.parent.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
        for item in results:
            item["blend_path"] = str(blend_path)
        print(f"[haussmann] Saved working blend: {blend_path}")

    return results


# ---------------------------------------------------------------------------
# Standalone Dry-Run Verification CLI
# ---------------------------------------------------------------------------

if __name__ == "__main__":
    import sys
    from blender.lib.export import SINGLE_GLB_BUDGET_MB, TOTAL_ASSETS_BUDGET_MB, export_glb
    from blender.lib.scene_setup import reset_scene

    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    compress_flag = "--compress" in argv
    bake_res_override = None
    for idx, arg in enumerate(argv):
        if arg == "--bake-res" and idx + 1 < len(argv):
            bake_res_override = int(argv[idx + 1])

    reset_scene(view_transform="AgX", configure_gpu=True, samples=48)
    assets = build_haussmann_district(
        bake_resolution=bake_res_override,
        render_preview=True,
        save_blend=True,
    )

    out_dir = WORK_DIR / "dryrun_haussmann"
    out_dir.mkdir(parents=True, exist_ok=True)
    total_bytes = 0
    for item in assets:
        glb_path = out_dir / f"{item['id']}.glb"
        exp = export_glb(
            objects=item["objects"],
            out_glb=glb_path,
            compress=compress_flag,
            mask_png_path=item["mask_path"],
            single_max_mb=SINGLE_GLB_BUDGET_MB,
            total_dir_for_budget=out_dir,
            total_max_mb=TOTAL_ASSETS_BUDGET_MB,
        )
        total_bytes += exp["size_bytes"]
        mat_names = [m["name"] for m in exp["materials"]]
        alpha_modes = [m["alphaMode"] for m in exp["materials"]]
        print(
            f"[dryrun] {item['id']}: {exp['size_mb']:.3f} MB | mats={len(mat_names)} {alpha_modes} | "
            f"TEXCOORD_1={exp['has_texcoord_1']} | maskRGB={exp['mask_rgb_preserved']} | "
            f"ext={exp['extensions_used']} | bounds={item['world_bounds']['min']}..{item['world_bounds']['max']}"
        )
    print(f"[dryrun] TOTAL ({len(assets)} GLBs, compress={compress_flag}): {total_bytes / (1024 * 1024):.3f} MB")
