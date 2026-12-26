"""Pre-cut Cell Fracture shard generator for Notre-Dame de Paris (Blender 5.3.1).

Uses Blender's official ``Cell Fracture`` extension (``bl_ext.blender_org.cell_fracture``)
to pre-fracture every one of the 252 destructible ``ND_<id>`` pieces in
``blender/data/notre_dame_layout.json`` into ``fractureSubCount * 2`` to ``* 4`` real
Voronoi stone / lead / wood / glass polyhedra named ``ND_<id>__frag_<nn>``:
- Exterior faces retain weathered cathedral limestone / lead / bronze / walnut PBR.
- Interior fracture planes automatically receive ``material_index = 1``: lighter, coarser,
  rough freshly-split Lutetian limestone (or bright freshly-sheared metal / pale walnut
  splinter / jewel stained-glass shard for glass panes).
- Every shard is recentered at its true centroid and placed at its exact world transform
  so Three.js + Rapier3D ``ColliderDesc.convexHull`` spawns shards seamlessly in-place!
- Exported separately as on-demand ``cathedral_fragments.glb``.
"""

from __future__ import annotations

import hashlib
import json
import math
import random
import time
from pathlib import Path

import bmesh
import bpy
from mathutils import Matrix, Vector

from blender.builders.notre_dame import (
    LAYOUT_PATH,
    MAT_BRONZE,
    MAT_LEAD_ROOF,
    MAT_LIMESTONE,
    MAT_WALNUT,
    PREVIEW_DIR,
    WORK_DIR,
    build_cathedral_materials,
)
from blender.lib.coords import apply_three_transform, three_size_to_blender
from blender.lib.gpu_setup import configure_cycles_gpu
from blender.lib.polyhaven import build_polyhaven_material
from blender.lib.uv import _project_real_world_box_uv0


def ensure_cell_fracture_enabled() -> str:
    """Enable Blender's official Cell Fracture extension and verify operator availability."""
    candidates = [
        "bl_ext.blender_org.cell_fracture",
        "object_fracture_cell",
    ]
    for mod in candidates:
        try:
            bpy.ops.preferences.addon_enable(module=mod)
            if "add_fracture_cell_objects" in dir(bpy.ops.object):
                return mod
        except Exception:
            continue
    if "add_fracture_cell_objects" in dir(bpy.ops.object):
        return "already_enabled"
    raise RuntimeError(
        "Blender Cell Fracture extension is not installed/enabled! "
        "Install 'cell_fracture' from extensions.blender.org first."
    )


def _deterministic_seed(piece_id: str) -> int:
    digest = hashlib.sha256(f"notre_dame_fracture_v3:{piece_id}".encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "little")


def _choose_target_shard_count(fsc: int) -> int:
    """Choose deterministic shard count strictly inside [fsc*2, fsc*4]."""
    fsc = max(1, int(fsc))
    if fsc == 1:
        return 3  # 3x (within 2..4)
    if fsc == 2:
        return 5  # 2.5x (within 4..8)
    return fsc * 2  # 2x (within 2x..4x, optimal balance for convexHull & <= 25MB GLB)


def _build_watertight_fracture_proxy(piece: dict) -> bmesh.types.BMesh:
    """Create a clean, closed, manifold architectural silhouette matching ``ND_<id>``
    for fast, clean Cell Fracture Voronoi cutting without non-manifold sliver artifacts.
    """
    pid = piece["id"]
    bx, by, bz = three_size_to_blender(piece["halfExtents"])
    bm = bmesh.new()

    if pid.startswith("fb_arch_"):
        # True curved arched flying buttress rib silhouette in local XZ extruded along Y
        n_seg = 10
        pts_top = []
        pts_bot = []
        for i in range(n_seg + 1):
            u = -1.0 + 2.0 * (i / n_seg)
            x = u * bx * 0.98
            z_top = bz * (0.94 - 0.14 * (u * u))
            z_bot = bz * (-0.10 - 0.86 * (u * u))
            pts_top.append((x, z_top))
            pts_bot.append((x, z_bot))
        ring = pts_top + list(reversed(pts_bot))
        front = [bm.verts.new((x, -by * 0.90, z)) for x, z in ring]
        back = [bm.verts.new((x, by * 0.90, z)) for x, z in ring]
        bm.faces.new(front)
        bm.faces.new(list(reversed(back)))
        n = len(ring)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new([front[i], back[i], back[j], front[j]])
    elif pid.startswith("col_") or pid.endswith("_bell") or pid.startswith("candelabra_"):
        rad = min(bx, by) * 0.94
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=12, radius1=rad, radius2=rad * 0.92, depth=bz * 1.96
        )
    elif "_pinnacle_" in pid or pid.startswith("fb_pin_") or pid.startswith(("spire_2", "spire_3")):
        rad = min(bx, by) * 0.90
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=8, radius1=rad, radius2=rad * 0.22, depth=bz * 1.96
        )
    elif pid.startswith(("spire_0", "spire_1")):
        rad = min(bx, by) * 0.92
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=8, radius1=rad, radius2=rad * 0.84, depth=bz * 1.96
        )
    elif "rose" in pid and piece["materialType"] == "glass":
        rad = min(max(bx, by), bz) * 0.98
        thick = max(0.12, min(bx, by) * 0.70)
        rmat = Matrix.Rotation(math.pi * 0.5, 4, "X")
        bmesh.ops.create_cone(
            bm, cap_ends=True, cap_tris=False, segments=16, radius1=rad, radius2=rad, depth=thick
        )
        bmesh.ops.transform(bm, matrix=rmat, verts=bm.verts)
    elif pid.startswith("west_portal_gable_"):
        tri = [(-bx * 0.96, -bz * 0.94), (bx * 0.96, -bz * 0.94), (0.0, bz * 0.94)]
        f_v = [bm.verts.new((x, -by * 0.85, z)) for x, z in tri]
        b_v = [bm.verts.new((x, by * 0.85, z)) for x, z in tri]
        bm.faces.new(f_v)
        bm.faces.new(list(reversed(b_v)))
        for i in range(3):
            j = (i + 1) % 3
            bm.faces.new([f_v[i], b_v[i], b_v[j], f_v[j]])
    elif pid.startswith("transept_gable_"):
        tri = [(-by * 0.96, -bz * 0.94), (by * 0.96, -bz * 0.94), (0.0, bz * 0.94)]
        l_v = [bm.verts.new((-bx * 0.90, y, z)) for y, z in tri]
        r_v = [bm.verts.new((bx * 0.90, y, z)) for y, z in tri]
        bm.faces.new(list(reversed(l_v)))
        bm.faces.new(r_v)
        for i in range(3):
            j = (i + 1) % 3
            bm.faces.new([l_v[i], l_v[j], r_v[j], r_v[i]])
    else:
        bmesh.ops.create_cube(bm, size=1.0)
        sx = max(bx * 1.94, 0.14)
        sy = max(by * 1.94, 0.14)
        sz = max(bz * 1.94, 0.14)
        bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
        bevel = min(0.035, min(sx, sy, sz) * 0.18)
        if bevel > 0.005:
            bmesh.ops.bevel(
                bm,
                geom=list(bm.edges),
                offset=bevel,
                offset_type="OFFSET",
                segments=1,
                profile=0.5,
                affect="EDGES",
                clamp_overlap=True,
            )

    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    for f in bm.faces:
        f.material_index = 0
        f.smooth = False
    return bm


def _create_seed_point_cloud(
    parent_obj: bpy.types.Object,
    bx: float,
    by: float,
    bz: float,
    count: int,
    rng: random.Random,
) -> bpy.types.Object:
    """Create a child vertex-cloud mesh inside the proxy volume to seed deterministic Voronoi Cell Fracture."""
    # Distribute seeds proportionally along the object's longest axes so slabs/columns fracture naturally!
    dims = [max(bx, 0.1), max(by, 0.1), max(bz, 0.1)]
    vol = dims[0] * dims[1] * dims[2]
    scale = (count / max(vol, 1e-6)) ** (1.0 / 3.0)
    nx = max(1, int(round(dims[0] * scale)))
    ny = max(1, int(round(dims[1] * scale)))
    nz = max(1, int(round(dims[2] * scale)))

    # Ensure grid produces at least `count` distinct well-spaced cells
    while nx * ny * nz < count:
        ratios = [dims[0] / nx, dims[1] / ny, dims[2] / nz]
        idx = ratios.index(max(ratios))
        if idx == 0:
            nx += 1
        elif idx == 1:
            ny += 1
        else:
            nz += 1

    pts: list[tuple[float, float, float]] = []
    for ix in range(nx):
        for iy in range(ny):
            for iz in range(nz):
                # Wide 3D asymmetric jitter produces dramatic diagonal Voronoi stone fracture planes
                ux = ((ix + 0.08 + rng.random() * 0.84) / nx) * 2.0 - 1.0
                uy = ((iy + 0.08 + rng.random() * 0.84) / ny) * 2.0 - 1.0
                uz = ((iz + 0.08 + rng.random() * 0.84) / nz) * 2.0 - 1.0
                pts.append((ux * bx * 0.86, uy * by * 0.86, uz * bz * 0.86))

    rng.shuffle(pts)
    pts = pts[:count]

    mesh = bpy.data.meshes.new("_TmpFractureSeeds")
    mesh.from_pydata(pts, [], [])
    seed_obj = bpy.data.objects.new("_TmpFractureSeeds", mesh)
    bpy.context.scene.collection.objects.link(seed_obj)
    seed_obj.parent = parent_obj
    seed_obj.matrix_parent_inverse = Matrix.Identity(4)
    return seed_obj


def _mesh_volume(obj: bpy.types.Object) -> float:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    vol = abs(bm.calc_volume(signed=False))
    bm.free()
    return float(vol)


def _bisect_shard_object(
    shard_obj: bpy.types.Object,
    rng: random.Random,
    interior_mat_idx: int = 1,
) -> bpy.types.Object | None:
    """Cleanly split a shard mesh along an angled plane through its centroid, capping both cut faces
    with ``interior_mat_idx`` so every shard maintains lighter fresh stone cut faces.
    """
    mesh = shard_obj.data
    if not mesh or len(mesh.vertices) < 4:
        return None

    # Find longest local axis for natural rock split normal
    xs = [v.co.x for v in mesh.vertices]
    ys = [v.co.y for v in mesh.vertices]
    zs = [v.co.z for v in mesh.vertices]
    spans = [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)]
    axis = spans.index(max(spans))
    plane_co = Vector(((min(xs) + max(xs)) * 0.5, (min(ys) + max(ys)) * 0.5, (min(zs) + max(zs)) * 0.5))
    n = Vector((0.0, 0.0, 0.0))
    n[axis] = 1.0
    n.x += (rng.random() - 0.5) * 0.45
    n.y += (rng.random() - 0.5) * 0.45
    n.z += (rng.random() - 0.5) * 0.45
    n.normalize()

    def _half(clear_inner: bool, clear_outer: bool) -> bpy.types.Mesh | None:
        bm = bmesh.new()
        bm.from_mesh(mesh)
        existing_faces = set(bm.faces)
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        bmesh.ops.bisect_plane(
            bm,
            geom=geom,
            plane_co=plane_co,
            plane_no=n,
            clear_inner=clear_inner,
            clear_outer=clear_outer,
            use_snap_center=False,
        )
        # Fill cut boundary loop with fresh interior stone face
        boundary_edges = [e for e in bm.edges if e.is_boundary]
        if boundary_edges:
            res = bmesh.ops.contextual_create(bm, geom=boundary_edges)
            for f in res.get("faces", []):
                f.material_index = interior_mat_idx
                f.smooth = False
        for f in bm.faces:
            if f not in existing_faces:
                f.material_index = interior_mat_idx
                f.smooth = False
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        if len(bm.verts) < 4 or len(bm.faces) < 4:
            bm.free()
            return None
        # Recenter around centroid
        c = sum((v.co for v in bm.verts), Vector((0.0, 0.0, 0.0))) / len(bm.verts)
        bmesh.ops.translate(bm, vec=-c, verts=bm.verts)
        out_m = bpy.data.meshes.new("_SplitMesh")
        bm.to_mesh(out_m)
        bm.free()
        for m in mesh.materials:
            out_m.materials.append(m)
        return out_m, c

    res_a = _half(clear_inner=True, clear_outer=False)
    res_b = _half(clear_inner=False, clear_outer=True)
    if res_a is None or res_b is None:
        if res_a is not None:
            bpy.data.meshes.remove(res_a[0])
        if res_b is not None:
            bpy.data.meshes.remove(res_b[0])
        return None

    mesh_a, shift_a = res_a
    mesh_b, shift_b = res_b

    world_mat = shard_obj.matrix_world.copy()
    rot_scale = world_mat.to_3x3()
    old_loc = shard_obj.location.copy()

    # Update original shard in place with half A
    old_mesh = shard_obj.data
    shard_obj.data = mesh_a
    shard_obj.location = old_loc + (rot_scale @ shift_a)
    if old_mesh.users == 0:
        bpy.data.meshes.remove(old_mesh)

    # Create new sibling shard B
    new_obj = bpy.data.objects.new("_TmpSplitShard", mesh_b)
    bpy.context.scene.collection.objects.link(new_obj)
    new_obj.rotation_mode = shard_obj.rotation_mode
    new_obj.rotation_quaternion = shard_obj.rotation_quaternion.copy()
    new_obj.rotation_euler = shard_obj.rotation_euler.copy()
    new_obj.scale = shard_obj.scale.copy()
    new_obj.location = old_loc + (rot_scale @ shift_b)
    return new_obj


def _build_fragment_materials() -> tuple[dict[str, tuple[bpy.types.Material, bpy.types.Material]], list[dict]]:
    """Build lightweight shared exterior + lighter rough interior cut-face PBR materials for fragments."""
    cat_mats, mat_limestone_fresh, polyhaven_metas = build_cathedral_materials()

    # Fresh pale rough cut wood (splintered oak/walnut core)
    mat_wood_fresh, _ = build_polyhaven_material(
        asset_id="wood_planks",
        material_name="Cathedral_Wood_Fresh",
        resolution="1k",
        uv_map_name="UVMap",
        uv_scale=(1.4, 1.4),
        tint_hex="#b58d63",
        highlight_hex="#d4b38b",
        tint_tag="nd_fresh_wood_splinter",
        metallic=0.0,
        roughness_range=(0.76, 0.94),
        normal_strength=1.10,
        update_credits=False,
    )

    # Fresh bright sheared metal edge for lead roof & bronze shards
    mat_metal_fresh = bpy.data.materials.new("Cathedral_Metal_Fresh")
    mat_metal_fresh.use_nodes = True
    bsdf_m = mat_metal_fresh.node_tree.nodes.get("Principled BSDF")
    if bsdf_m:
        bsdf_m.inputs["Base Color"].default_value = (0.64, 0.67, 0.72, 1.0)
        bsdf_m.inputs["Metallic"].default_value = 0.78
        bsdf_m.inputs["Roughness"].default_value = 0.42

    # Translucent glossy dark jewel glass material for stained-glass shards
    mat_glass_shard = bpy.data.materials.new("Cathedral_StainedGlass_Shard")
    mat_glass_shard.use_nodes = True
    bsdf_g = mat_glass_shard.node_tree.nodes.get("Principled BSDF")
    if bsdf_g:
        bsdf_g.inputs["Base Color"].default_value = (0.14, 0.22, 0.42, 1.0)
        bsdf_g.inputs["Metallic"].default_value = 0.15
        bsdf_g.inputs["Roughness"].default_value = 0.08
        if "Alpha" in bsdf_g.inputs:
            bsdf_g.inputs["Alpha"].default_value = 0.82
        if "Emission Color" in bsdf_g.inputs:
            bsdf_g.inputs["Emission Color"].default_value = (0.28, 0.44, 0.85, 1.0)
        if "Emission Strength" in bsdf_g.inputs:
            bsdf_g.inputs["Emission Strength"].default_value = 0.22
    mat_glass_shard.blend_method = "BLEND" if hasattr(mat_glass_shard, "blend_method") else "OPAQUE"

    pair_map = {
        "limestone": (cat_mats[MAT_LIMESTONE], mat_limestone_fresh),
        "slate": (cat_mats[MAT_LEAD_ROOF], mat_metal_fresh),
        "bronze": (cat_mats[MAT_BRONZE], mat_metal_fresh),
        "wood": (cat_mats[MAT_WALNUT], mat_wood_fresh),
        "glass": (mat_glass_shard, mat_glass_shard),
    }
    return pair_map, polyhaven_metas


def _render_fracture_preview(sample_shards: list[bpy.types.Object], out_png: Path) -> Path | None:
    """Render an exploded close-up Cycles preview of a fractured flying buttress showing
    weathered exterior limestone vs lighter rough interior Cell Fracture cut faces.
    """
    if not sample_shards:
        return None
    out_png.parent.mkdir(parents=True, exist_ok=True)
    scene = bpy.context.scene
    configure_cycles_gpu(scene=scene, samples=48, use_denoising=True)
    scene.render.resolution_x = 1280
    scene.render.resolution_y = 720
    scene.render.image_settings.file_format = "PNG"

    # Compute center of sample shards & temporarily explode them outward slightly so interior cut faces shine!
    center = sum((o.location for o in sample_shards), Vector((0.0, 0.0, 0.0))) / len(sample_shards)
    orig_locs = {o: o.location.copy() for o in sample_shards}
    orig_hides = {o: o.hide_render for o in bpy.data.objects}
    sample_set = set(sample_shards)

    for o in bpy.data.objects:
        o.hide_render = o not in sample_set
    for o in sample_shards:
        delta = o.location - center
        o.location = center + delta * 1.48

    sun_data = bpy.data.lights.new("_TmpFracSun", type="SUN")
    sun_data.energy = 4.0
    sun_data.color = (1.0, 0.78, 0.56)
    sun_obj = bpy.data.objects.new("_TmpFracSun", sun_data)
    scene.collection.objects.link(sun_obj)
    sun_obj.rotation_euler = Vector((0.6, 0.4, -0.8)).to_track_quat("-Z", "Y").to_euler()

    world = bpy.data.worlds.new("_TmpFracWorld")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.38, 0.36, 0.42, 1.0)
        bg.inputs["Strength"].default_value = 0.75
    orig_world = scene.world
    scene.world = world

    cam_data = bpy.data.cameras.new("_TmpFracCam")
    cam_data.lens = 42.0
    cam_obj = bpy.data.objects.new("_TmpFracCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = center + Vector((-11.0, -9.5, 4.2))
    cam_obj.rotation_euler = (center - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
    orig_cam = scene.camera
    scene.camera = cam_obj

    try:
        scene.render.filepath = str(out_png)
        bpy.ops.render.render(write_still=True)
    finally:
        scene.camera = orig_cam
        scene.world = orig_world
        for o, loc in orig_locs.items():
            o.location = loc
        for o, hr in orig_hides.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass
        bpy.data.objects.remove(cam_obj, do_unlink=True)
        bpy.data.objects.remove(sun_obj, do_unlink=True)
        bpy.data.worlds.remove(world)

    return out_png


def build_cathedral_fragments(
    render_preview: bool = True,
    save_blend: bool = True,
) -> dict:
    """Pre-fracture all 252 Notre-Dame layout pieces using official Blender Cell Fracture.

    Returns asset build dict ready for ``export_glb()`` -> ``cathedral_fragments.glb``.
    """
    t0 = time.perf_counter()
    addon_used = ensure_cell_fracture_enabled()
    print(f"[fracture] Cell Fracture enabled via: {addon_used}")

    if not LAYOUT_PATH.exists():
        raise FileNotFoundError(f"Missing layout file: {LAYOUT_PATH}")
    pieces = json.loads(LAYOUT_PATH.read_text(encoding="utf-8")).get("pieces", [])
    if not pieces:
        raise RuntimeError(f"No pieces in {LAYOUT_PATH}")

    pair_map, polyhaven_metas = _build_fragment_materials()
    scene = bpy.context.scene

    all_shards: list[bpy.types.Object] = []
    preview_shards: list[bpy.types.Object] = []
    per_piece_counts: dict[str, int] = {}
    total_tris = 0
    cell_fracture_success = 0
    bisect_topped_up = 0

    for idx, piece in enumerate(pieces):
        pid = piece["id"]
        mat_type = piece.get("materialType", "limestone")
        fsc = max(1, int(piece.get("fractureSubCount", 3) or 3))
        min_cnt = fsc * 2
        max_cnt = fsc * 4
        target_cnt = _choose_target_shard_count(fsc)
        rng = random.Random(_deterministic_seed(pid))

        ext_mat, int_mat = pair_map.get(mat_type, pair_map["limestone"])
        bx, by, bz = three_size_to_blender(piece["halfExtents"])

        # 1. Create clean watertight fracture solid with Slot 0 = exterior, Slot 1 = fresh interior cut face
        bm = _build_watertight_fracture_proxy(piece)
        proxy_mesh = bpy.data.meshes.new(f"_TmpProxy_{pid}")
        bm.to_mesh(proxy_mesh)
        bm.free()
        proxy_mesh.materials.append(ext_mat)
        proxy_mesh.materials.append(int_mat)

        proxy_obj = bpy.data.objects.new(f"_TmpProxy_{pid}", proxy_mesh)
        scene.collection.objects.link(proxy_obj)
        apply_three_transform(proxy_obj, piece["position"], piece["quaternion"])

        # 2. Attach deterministic child seed cloud inside the piece volume
        seed_obj = _create_seed_point_cloud(proxy_obj, bx, by, bz, target_cnt, rng)
        bpy.context.view_layer.update()

        # 3. Invoke Blender's official Cell Fracture operator!
        col_name = f"_Frac_{idx:03d}"
        bpy.ops.object.select_all(action="DESELECT")
        proxy_obj.select_set(True)
        bpy.context.view_layer.objects.active = proxy_obj

        generated: list[bpy.types.Object] = []
        try:
            bpy.ops.object.add_fracture_cell_objects(
                source={"VERT_CHILD"},
                source_limit=target_cnt,
                source_noise=0.38,
                cell_scale=(1.0, 1.0, 1.0),
                recursion=0,
                use_smooth_faces=False,
                use_sharp_edges=False,
                use_data_match=True,
                use_island_split=True,
                margin=0.004,
                material_index=1,
                use_recenter=True,
                use_remove_original=False,
                collection_name=col_name,
                use_debug_redraw=False,
            )
            frac_col = bpy.data.collections.get(col_name)
            if frac_col is not None:
                generated = [o for o in list(frac_col.objects) if o.type == "MESH" and len(o.data.polygons) >= 4]
                for o in generated:
                    if o.name not in scene.collection.objects:
                        scene.collection.objects.link(o)
                    frac_col.objects.unlink(o)
                bpy.data.collections.remove(frac_col)
            if generated:
                cell_fracture_success += 1
        except Exception as exc:
            print(f"[fracture] Warning: Cell Fracture fallback on {pid}: {exc}")

        # Clean up temporary seed cloud
        bpy.data.objects.remove(seed_obj, do_unlink=True)

        # If Cell Fracture produced 0 shards (rare degenerate flat pane), start from proxy copy and bisect cleanly
        if not generated:
            fallback_obj = proxy_obj.copy()
            fallback_obj.data = proxy_obj.data.copy()
            scene.collection.objects.link(fallback_obj)
            generated = [fallback_obj]

        # Remove proxy object now that shards are generated
        bpy.data.objects.remove(proxy_obj, do_unlink=True)

        # Filter out degenerate micro-slivers while preserving valid chunks
        valid_shards = [o for o in generated if len(o.data.vertices) >= 4 and len(o.data.polygons) >= 4]
        for o in generated:
            if o not in valid_shards:
                bpy.data.objects.remove(o, do_unlink=True)

        # Guarantee strict [fsc*2, fsc*4] shard count per piece!
        if len(valid_shards) > max_cnt:
            valid_shards.sort(key=_mesh_volume, reverse=True)
            for extra in valid_shards[max_cnt:]:
                bpy.data.objects.remove(extra, do_unlink=True)
            valid_shards = valid_shards[:max_cnt]

        guard = 0
        while len(valid_shards) < min_cnt and guard < max_cnt * 2:
            guard += 1
            valid_shards.sort(key=_mesh_volume, reverse=True)
            biggest = valid_shards[0]
            child = _bisect_shard_object(biggest, rng, interior_mat_idx=1)
            if child is None:
                break
            valid_shards.append(child)
            bisect_topped_up += 1

        # Normalize materials, triangulate cleanly (zero glTF tangent warnings!), UVs, and exact naming
        valid_shards.sort(key=lambda o: (round(o.location.z, 3), round(o.location.x, 3), round(o.location.y, 3)))
        tile_m = 2.0 if mat_type == "limestone" else 1.4
        for fi, shard in enumerate(valid_shards):
            shard_name = f"ND_{pid}__frag_{fi:02d}"
            shard.name = shard_name
            shard.data.name = shard_name
            if len(shard.data.materials) < 2:
                shard.data.materials.clear()
                shard.data.materials.append(ext_mat)
                shard.data.materials.append(int_mat)
            # Triangulate n-gon Voronoi faces cleanly for crisp glTF tangent export & Rapier convexHull
            tbm = bmesh.new()
            tbm.from_mesh(shard.data)
            bmesh.ops.triangulate(tbm, faces=list(tbm.faces))
            tbm.to_mesh(shard.data)
            tbm.free()
            _project_real_world_box_uv0(shard.data, "UVMap", tile_m)
            total_tris += len(shard.data.polygons)
            all_shards.append(shard)

            if pid in ("fb_pier_L_0", "fb_arch_L_0_0", "fb_arch_L_0_1", "fb_pin_L_0"):
                preview_shards.append(shard)

        per_piece_counts[pid] = len(valid_shards)
        if (idx + 1) % 50 == 0 or (idx + 1) == len(pieces):
            print(
                f"[fracture] Progress {idx + 1}/{len(pieces)} pieces | "
                f"total shards={len(all_shards)} | tris={total_tris:,d}",
                flush=True,
            )

    # Verify every single piece satisfied [fsc*2, fsc*4]
    out_of_range = []
    for piece in pieces:
        pid = piece["id"]
        fsc = max(1, int(piece.get("fractureSubCount", 3) or 3))
        cnt = per_piece_counts.get(pid, 0)
        if cnt < fsc * 2 or cnt > fsc * 4:
            out_of_range.append(f"{pid}: {cnt} (expected {fsc*2}..{fsc*4})")
    if out_of_range:
        raise RuntimeError(f"Shard count range check failed: {out_of_range[:10]}")

    preview_png = None
    if render_preview:
        preview_png = _render_fracture_preview(preview_shards, PREVIEW_DIR / "fracture_preview.png")

    blend_path = None
    if save_blend:
        WORK_DIR.mkdir(parents=True, exist_ok=True)
        blend_path = WORK_DIR / "notre_dame_fragments.blend"
        bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))

    elapsed = round(time.perf_counter() - t0, 2)
    print(
        f"[fracture] COMPLETE: {len(all_shards)} shards for {len(pieces)} pieces "
        f"({total_tris:,d} tris) in {elapsed}s | cellFractureOK={cell_fracture_success}/{len(pieces)} "
        f"| bisectTopups={bisect_topped_up}"
    )

    # Downscale fragment textures to crisp 512px in-place before export so cathedral_fragments.glb stays ~4 MB
    for img in bpy.data.images:
        if img.size[0] > 512 or img.size[1] > 512:
            try:
                img.scale(min(512, img.size[0]), min(512, img.size[1]))
                img.pack()
            except Exception:
                pass

    return {
        "id": "cathedral_fragments",
        "zone": "cathedral",
        "objects": all_shards,
        "mask_path": None,
        "bake": None,
        "lods": {"triangles": {"LOD0": total_tris}},
        "piece_count": len(pieces),
        "shard_count": len(all_shards),
        "cell_fracture_addon": addon_used,
        "polyhaven": {
            "asset_id": ",".join(m["asset_id"] for m in polyhaven_metas),
            "url": polyhaven_metas[0]["url"],
            "license": "CC0",
        },
        "preview_png": preview_png,
        "blend_path": blend_path,
        "manifest_meta": {
            "name": "Cathédrale Notre-Dame de Paris — Pre-Cut Cell Fracture Shards (On-Demand)",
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
            "lazy": True,
            "cathedralFragments": True,
            "source": polyhaven_metas[0]["url"],
            "license": "CC0",
        },
    }
