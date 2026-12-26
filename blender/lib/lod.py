"""LOD0/LOD1/LOD2 generation, ND naming helpers, and orthographic transparent impostor rendering."""

from __future__ import annotations

import math
from pathlib import Path

import bmesh
import bpy
from mathutils import Vector

from .gpu_setup import configure_cycles_gpu


def format_lod_name(area: str, asset: str, index: int, level: int) -> str:
    """Format standard LOD node name: ``<area>_<asset>_<index>_LOD<0|1|2>``."""
    return f"{area}_{asset}_{int(index):02d}_LOD{int(level)}"


def format_lod_stem(stem: str, level: int) -> str:
    """Format LOD node name from an existing stem: ``<stem>_LOD<0|1|2>``."""
    clean = stem
    for sfx in ("_LOD0", "_LOD1", "_LOD2"):
        if clean.endswith(sfx):
            clean = clean[: -len(sfx)]
            break
    return f"{clean}_LOD{int(level)}"


def format_nd_name(nd_id: str, frag_idx: int | None = None) -> str:
    """Format destructible Notre-Dame piece or fracture fragment node name."""
    prefix = nd_id if nd_id.startswith("ND_") else f"ND_{nd_id}"
    if frag_idx is None:
        return prefix
    return f"{prefix}__frag_{int(frag_idx):02d}"


def count_mesh_triangles(obj: bpy.types.Object) -> int:
    """Count triangulated face count of a mesh object without modifying it."""
    if obj.type != "MESH" or obj.data is None:
        return 0
    return sum(max(0, len(p.vertices) - 2) for p in obj.data.polygons)


def _duplicate_mesh_object(src: bpy.types.Object, new_name: str) -> bpy.types.Object:
    dup_mesh = src.data.copy()
    dup_mesh.name = f"{new_name}_Mesh"
    dup_obj = bpy.data.objects.new(new_name, dup_mesh)
    dup_obj.matrix_world = src.matrix_world.copy()
    for col in src.users_collection:
        col.objects.link(dup_obj)
    if not dup_obj.users_collection:
        bpy.context.scene.collection.objects.link(dup_obj)
    return dup_obj


def _sanitize_mesh_for_gltf(obj: bpy.types.Object) -> None:
    """Triangulate any N-gons (>4 verts) for valid MikkTSpace tangents and validate mesh topology."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    ngons = [f for f in bm.faces if len(f.verts) > 4]
    if ngons:
        bmesh.ops.triangulate(bm, faces=ngons)
    bm.normal_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.validate(clean_customdata=False)
    obj.data.update()


def _apply_decimate(obj: bpy.types.Object, target_ratio: float, lod0_tris: int) -> int:
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    # First try preserving UV seams + material boundaries
    mod = obj.modifiers.new(name="LOD_Decimate", type="DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = float(target_ratio)
    mod.use_collapse_triangulate = True
    mod.delimit = {"MATERIAL", "SEAM"}
    bpy.ops.object.modifier_apply(modifier=mod.name)

    cur_tris = count_mesh_triangles(obj)
    # If seam constraints prevented reaching target ratio, run a gentle second pass on material-delimited collapse
    desired_tris = max(48, int(round(lod0_tris * target_ratio)))
    if cur_tris > int(desired_tris * 1.35) and cur_tris > 64:
        extra_ratio = max(0.05, min(0.95, desired_tris / float(cur_tris)))
        mod2 = obj.modifiers.new(name="LOD_Decimate_Refine", type="DECIMATE")
        mod2.decimate_type = "COLLAPSE"
        mod2.ratio = extra_ratio
        mod2.use_collapse_triangulate = True
        mod2.delimit = {"MATERIAL"}
        bpy.ops.object.modifier_apply(modifier=mod2.name)
        cur_tris = count_mesh_triangles(obj)

    _sanitize_mesh_for_gltf(obj)
    return count_mesh_triangles(obj)


def generate_lods(
    lod0_obj: bpy.types.Object,
    stem: str | None = None,
    ratios: tuple[float, float] = (0.40, 0.12),
) -> dict:
    """Generate ``<stem>_LOD0``, ``<stem>_LOD1`` (~40%), and ``<stem>_LOD2`` (~12%) preserving UV0 & UV1."""
    if lod0_obj.type != "MESH" or lod0_obj.data is None:
        raise TypeError(f"generate_lods expects a MESH object, got {lod0_obj.type!r}")

    base_stem = stem or lod0_obj.name
    for sfx in ("_LOD0", "_LOD1", "_LOD2"):
        if base_stem.endswith(sfx):
            base_stem = base_stem[: -len(sfx)]
            break

    lod0_name = format_lod_stem(base_stem, 0)
    lod1_name = format_lod_stem(base_stem, 1)
    lod2_name = format_lod_stem(base_stem, 2)

    lod0_obj.name = lod0_name
    lod0_obj.data.name = f"{lod0_name}_Mesh"
    _sanitize_mesh_for_gltf(lod0_obj)
    t0 = count_mesh_triangles(lod0_obj)

    lod1_obj = _duplicate_mesh_object(lod0_obj, lod1_name)
    t1 = _apply_decimate(lod1_obj, ratios[0], t0)

    lod2_obj = _duplicate_mesh_object(lod0_obj, lod2_name)
    t2 = _apply_decimate(lod2_obj, ratios[1], t0)

    # Verify both UV layers survived on every LOD
    for lvl_name, obj in (("LOD0", lod0_obj), ("LOD1", lod1_obj), ("LOD2", lod2_obj)):
        if len(obj.data.uv_layers) < 2:
            raise RuntimeError(
                f"{lvl_name} ({obj.name}) lost UV layers during decimation: {[u.name for u in obj.data.uv_layers]}"
            )

    return {
        "stem": base_stem,
        "LOD0": lod0_obj,
        "LOD1": lod1_obj,
        "LOD2": lod2_obj,
        "triangles": {"LOD0": t0, "LOD1": t1, "LOD2": t2},
        "ratios_actual": {
            "LOD1": round(t1 / max(t0, 1), 3),
            "LOD2": round(t2 / max(t0, 1), 3),
        },
    }


def _world_bbox(obj: bpy.types.Object) -> tuple[Vector, Vector]:
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    mins = Vector((min(v.x for v in corners), min(v.y for v in corners), min(v.z for v in corners)))
    maxs = Vector((max(v.x for v in corners), max(v.y for v in corners), max(v.z for v in corners)))
    return mins, maxs


def render_ortho_impostor(
    obj: bpy.types.Object,
    out_png: Path | str,
    size: int = 512,
    samples: int = 48,
    create_card_object: bool = True,
    stem: str | None = None,
) -> dict:
    """Render a transparent orthographic front view of ``obj`` for distant billboard impostors.

    Optionally builds a grounded 2-triangle billboard plane named ``<stem>_impostor``
    matching ``asset-loader.js``'s Y-billboarding & no-shadow impostor convention.
    """
    out_path = Path(out_png)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    base_stem = stem or obj.name
    for sfx in ("_LOD0", "_LOD1", "_LOD2", "_impostor"):
        if base_stem.endswith(sfx):
            base_stem = base_stem[: -len(sfx)]
            break

    scene = bpy.context.scene
    mins, maxs = _world_bbox(obj)
    center = (mins + maxs) * 0.5
    width = max(maxs.x - mins.x, 0.25)
    depth = max(maxs.y - mins.y, 0.25)
    height = max(maxs.z - mins.z, 0.25)
    ortho_scale = max(width, height) * 1.06

    # Save previous scene render state
    prev_cam = scene.camera
    prev_res_x = scene.render.resolution_x
    prev_res_y = scene.render.resolution_y
    prev_pct = scene.render.resolution_percentage
    prev_transp = scene.render.film_transparent
    prev_fmt = scene.render.image_settings.file_format
    prev_mode = scene.render.image_settings.color_mode
    prev_fp = scene.render.filepath
    prev_samples = scene.cycles.samples
    prev_hide_render = {o: o.hide_render for o in bpy.data.objects}

    # Isolate target object for clean transparent silhouette render
    for o in bpy.data.objects:
        o.hide_render = o != obj

    cam_data = bpy.data.cameras.new("_ImpostorOrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = ortho_scale
    cam_data.clip_start = 0.05
    cam_data.clip_end = 200.0
    cam_obj = bpy.data.objects.new("_ImpostorOrthoCam", cam_data)
    scene.collection.objects.link(cam_obj)
    cam_obj.location = (center.x, mins.y - max(depth, height) * 1.8 - 2.0, center.z)
    cam_obj.rotation_euler = (math.pi * 0.5, 0.0, 0.0)

    # Balanced soft key + fill sun lights for clean impostor shading
    key_data = bpy.data.lights.new("_ImpostorKey", type="SUN")
    key_data.energy = 3.2
    key_data.color = (1.0, 0.90, 0.78)
    key_obj = bpy.data.objects.new("_ImpostorKey", key_data)
    scene.collection.objects.link(key_obj)
    key_obj.rotation_euler = (math.radians(58.0), math.radians(14.0), math.radians(-38.0))

    fill_data = bpy.data.lights.new("_ImpostorFill", type="SUN")
    fill_data.energy = 1.1
    fill_data.color = (0.78, 0.88, 1.0)
    fill_obj = bpy.data.objects.new("_ImpostorFill", fill_data)
    scene.collection.objects.link(fill_obj)
    fill_obj.rotation_euler = (math.radians(65.0), math.radians(-12.0), math.radians(140.0))

    try:
        configure_cycles_gpu(scene=scene, samples=samples, use_denoising=True)
        scene.camera = cam_obj
        scene.render.resolution_x = int(size)
        scene.render.resolution_y = int(size)
        scene.render.resolution_percentage = 100
        scene.render.film_transparent = True
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGBA"
        scene.render.filepath = str(out_path)
        bpy.ops.render.render(write_still=True)
    finally:
        scene.camera = prev_cam
        scene.render.resolution_x = prev_res_x
        scene.render.resolution_y = prev_res_y
        scene.render.resolution_percentage = prev_pct
        scene.render.film_transparent = prev_transp
        scene.render.image_settings.file_format = prev_fmt
        scene.render.image_settings.color_mode = prev_mode
        scene.render.filepath = prev_fp
        scene.cycles.samples = prev_samples

        for tmp_obj in (cam_obj, key_obj, fill_obj):
            bpy.data.objects.remove(tmp_obj, do_unlink=True)
        bpy.data.cameras.remove(cam_data)
        bpy.data.lights.remove(key_data)
        bpy.data.lights.remove(fill_data)

        for o, hr in prev_hide_render.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass

    card_obj = None
    if create_card_object:
        card_name = f"{base_stem}_impostor"
        card_mesh = bpy.data.meshes.new(f"{card_name}_Mesh")
        bm = bmesh.new()
        half_s = ortho_scale * 0.5
        z0 = center.z - half_s
        z1 = center.z + half_s
        v0 = bm.verts.new((center.x - half_s, center.y, z0))
        v1 = bm.verts.new((center.x + half_s, center.y, z0))
        v2 = bm.verts.new((center.x + half_s, center.y, z1))
        v3 = bm.verts.new((center.x - half_s, center.y, z1))
        face = bm.faces.new((v0, v1, v2, v3))
        uv0 = bm.loops.layers.uv.new("UVMap")
        uv1 = bm.loops.layers.uv.new("UVMap_AO")
        uv_coords = ((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 1.0))
        for loop, uv in zip(face.loops, uv_coords):
            loop[uv0].uv = uv
            loop[uv1].uv = uv
        bm.normal_update()
        bm.to_mesh(card_mesh)
        bm.free()

        mat = bpy.data.materials.new(f"{card_name}_Mat")
        if getattr(mat, "node_tree", None) is None:
            mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out_n = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        bsdf.inputs["Roughness"].default_value = 0.85
        bsdf.inputs["Metallic"].default_value = 0.0
        tex = nt.nodes.new("ShaderNodeTexImage")
        img = bpy.data.images.load(str(out_path), check_existing=False)
        img.colorspace_settings.name = "sRGB"
        img.pack()
        tex.image = img
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
        nt.links.new(bsdf.outputs["BSDF"], out_n.inputs["Surface"])

        if hasattr(mat, "blend_method"):
            try:
                mat.blend_method = "CLIP"
            except Exception:
                pass

        card_mesh.materials.append(mat)
        card_obj = bpy.data.objects.new(card_name, card_mesh)
        for col in obj.users_collection:
            col.objects.link(card_obj)
        if not card_obj.users_collection:
            scene.collection.objects.link(card_obj)

    return {
        "impostor_png": str(out_path),
        "size": int(size),
        "ortho_scale": round(ortho_scale, 4),
        "card_object": card_obj,
    }
