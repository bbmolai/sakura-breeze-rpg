"""Cycles GPU baking on UV1 (UVMap_AO): packed (R=AO, G=Curvature, B=Dirt) mask + glTF Occlusion wiring."""

from __future__ import annotations

import math
import time
from pathlib import Path

import bmesh
import bpy
import numpy as np

from .gpu_setup import configure_cycles_gpu


def compute_surface_area_m2(obj: bpy.types.Object) -> float:
    """Compute exact world-space surface area of a mesh object in square meters."""
    if obj.type != "MESH" or obj.data is None:
        return 0.0
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    area = sum(f.calc_area() for f in bm.faces)
    bm.free()
    return float(area)


def choose_bake_resolution(area_m2: float, override: int | None = None) -> int:
    """Choose adaptive power-of-two bake resolution based on physical surface area."""
    if override is not None:
        val = max(256, min(4096, int(override)))
        p = 1 << int(round(math.log2(val)))
        return max(256, min(4096, p))
    if area_m2 < 2.0:
        return 512
    if area_m2 <= 12.0:
        return 1024
    return 2048


def _get_or_create_gltf_output_group() -> bpy.types.NodeTree:
    """Get or create Blender's official ``glTF Material Output`` node group with ``Occlusion`` float input."""
    group_name = "glTF Material Output"
    ng = bpy.data.node_groups.get(group_name)
    if ng is None:
        ng = bpy.data.node_groups.new(group_name, "ShaderNodeTree")
    has_occ = any(
        getattr(item, "name", None) == "Occlusion" and getattr(item, "in_out", "INPUT") == "INPUT"
        for item in ng.interface.items_tree
    )
    if not has_occ:
        ng.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return ng


def wire_gltf_occlusion_mask(
    mat: bpy.types.Material,
    mask_image: bpy.types.Image,
    uv1_name: str = "UVMap_AO",
) -> None:
    """Wire the R-channel of ``mask_image`` sampled on ``uv1_name`` into ``glTF Material Output.Occlusion``.

    Exports cleanly into glTF 2.0 as ``occlusionTexture`` referencing ``TEXCOORD_1``.
    """
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree

    mask_image.colorspace_settings.name = "Non-Color"
    try:
        mask_image.pack()
    except Exception:
        pass

    ng = _get_or_create_gltf_output_group()

    # Reuse existing glTF Material Output group node if present
    grp_node = None
    for n in nt.nodes:
        if n.type == "GROUP" and n.node_tree == ng:
            grp_node = n
            break
    if grp_node is None:
        grp_node = nt.nodes.new("ShaderNodeGroup")
        grp_node.node_tree = ng
        grp_node.name = "glTF Material Output"
        grp_node.location = (600, -280)

    uv_node = nt.nodes.new("ShaderNodeUVMap")
    uv_node.uv_map = uv1_name
    uv_node.location = (-320, -600)

    tex_node = nt.nodes.new("ShaderNodeTexImage")
    tex_node.name = "BakedMask_AO_Curv_Dirt"
    tex_node.image = mask_image
    tex_node.location = (-60, -600)

    sep_node = nt.nodes.new("ShaderNodeSeparateColor")
    sep_node.location = (260, -600)

    nt.links.new(uv_node.outputs["UV"], tex_node.inputs["Vector"])
    nt.links.new(tex_node.outputs["Color"], sep_node.inputs["Color"])
    nt.links.new(sep_node.outputs["Red"], grp_node.inputs["Occlusion"])


def _build_ao_bake_material(bake_img: bpy.types.Image, only_local: bool, distance: float, samples: int) -> bpy.types.Material:
    mat = bpy.data.materials.new("_TmpBake_AO")
    nt = mat.node_tree
    nt.nodes.clear()

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = max(4, int(samples))
    ao.only_local = bool(only_local)
    ao.inputs["Distance"].default_value = float(distance)

    nt.links.new(ao.outputs["AO"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _build_curvature_bake_material(bake_img: bpy.types.Image, bevel_radius: float = 0.025) -> bpy.types.Material:
    """Bake crisp edge-wear / curvature into [0..1] combining Cycles Bevel normal delta + Geometry Pointiness."""
    mat = bpy.data.materials.new("_TmpBake_Curvature")
    nt = mat.node_tree
    nt.nodes.clear()

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    bevel = nt.nodes.new("ShaderNodeBevel")
    bevel.samples = 4
    bevel.inputs["Radius"].default_value = float(bevel_radius)

    # Bevel edge factor: 1.0 - dot(bevel_normal, geom_normal), amplified into [0..1]
    dot_n = nt.nodes.new("ShaderNodeVectorMath")
    dot_n.operation = "DOT_PRODUCT"
    nt.links.new(bevel.outputs["Normal"], dot_n.inputs[0])
    nt.links.new(geom.outputs["Normal"], dot_n.inputs[1])

    sub_one = nt.nodes.new("ShaderNodeMath")
    sub_one.operation = "SUBTRACT"
    sub_one.inputs[0].default_value = 1.0
    nt.links.new(dot_n.outputs["Value"], sub_one.inputs[1])

    bevel_edge = nt.nodes.new("ShaderNodeMapRange")
    bevel_edge.clamp = True
    bevel_edge.inputs["From Min"].default_value = 0.0
    bevel_edge.inputs["From Max"].default_value = 0.16
    bevel_edge.inputs["To Min"].default_value = 0.0
    bevel_edge.inputs["To Max"].default_value = 1.0
    nt.links.new(sub_one.outputs["Value"], bevel_edge.inputs["Value"])

    # Pointiness contrast around 0.5
    point_map = nt.nodes.new("ShaderNodeMapRange")
    point_map.clamp = True
    point_map.inputs["From Min"].default_value = 0.44
    point_map.inputs["From Max"].default_value = 0.58
    point_map.inputs["To Min"].default_value = 0.0
    point_map.inputs["To Max"].default_value = 1.0
    nt.links.new(geom.outputs["Pointiness"], point_map.inputs["Value"])

    # Combine: 0.70 * bevel_edge + 0.30 * pointiness
    mul_b = nt.nodes.new("ShaderNodeMath")
    mul_b.operation = "MULTIPLY"
    mul_b.inputs[1].default_value = 0.70
    nt.links.new(bevel_edge.outputs["Result"], mul_b.inputs[0])

    mul_p = nt.nodes.new("ShaderNodeMath")
    mul_p.operation = "MULTIPLY"
    mul_p.inputs[1].default_value = 0.30
    nt.links.new(point_map.outputs["Result"], mul_p.inputs[0])

    add_curv = nt.nodes.new("ShaderNodeMath")
    add_curv.operation = "ADD"
    add_curv.use_clamp = True
    nt.links.new(mul_b.outputs["Value"], add_curv.inputs[0])
    nt.links.new(mul_p.outputs["Value"], add_curv.inputs[1])

    nt.links.new(add_curv.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _build_dirt_bake_material(bake_img: bpy.types.Image, only_local: bool, splash_height_m: float = 0.95) -> bpy.types.Material:
    """Bake cavity dirt + Parisian street ground-splash grime + organic noise into [0..1]."""
    mat = bpy.data.materials.new("_TmpBake_Dirt")
    nt = mat.node_tree
    nt.nodes.clear()

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    emit = nt.nodes.new("ShaderNodeEmission")

    # Fine-scale cavity grime (1 - AO)
    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 4
    ao.only_local = bool(only_local)
    ao.inputs["Distance"].default_value = 0.35

    inv_ao = nt.nodes.new("ShaderNodeMath")
    inv_ao.operation = "SUBTRACT"
    inv_ao.use_clamp = True
    inv_ao.inputs[0].default_value = 1.0
    nt.links.new(ao.outputs["AO"], inv_ao.inputs[1])

    # Ground-splash height mask (strongest near z = 0..splash_height_m)
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    sep_xyz = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(tex_coord.outputs["Object"], sep_xyz.inputs["Vector"])

    splash_map = nt.nodes.new("ShaderNodeMapRange")
    splash_map.clamp = True
    splash_map.inputs["From Min"].default_value = 0.0
    splash_map.inputs["From Max"].default_value = float(splash_height_m)
    splash_map.inputs["To Min"].default_value = 0.85
    splash_map.inputs["To Max"].default_value = 0.0
    nt.links.new(sep_xyz.outputs["Z"], splash_map.inputs["Value"])

    # 3D procedural grime noise on Object coords
    noise = nt.nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = 6.5
    noise.inputs["Detail"].default_value = 6.0
    noise.inputs["Roughness"].default_value = 0.65
    nt.links.new(tex_coord.outputs["Object"], noise.inputs["Vector"])

    noise_boost = nt.nodes.new("ShaderNodeMapRange")
    noise_boost.clamp = True
    noise_boost.inputs["From Min"].default_value = 0.28
    noise_boost.inputs["From Max"].default_value = 0.78
    noise_boost.inputs["To Min"].default_value = 0.55
    noise_boost.inputs["To Max"].default_value = 1.25
    nt.links.new(noise.outputs["Fac"], noise_boost.inputs["Value"])

    # Base dirt = max(cavity * 0.85, splash) * noise_boost
    cav_scale = nt.nodes.new("ShaderNodeMath")
    cav_scale.operation = "MULTIPLY"
    cav_scale.inputs[1].default_value = 0.90
    nt.links.new(inv_ao.outputs["Value"], cav_scale.inputs[0])

    comb_max = nt.nodes.new("ShaderNodeMath")
    comb_max.operation = "MAXIMUM"
    nt.links.new(cav_scale.outputs["Value"], comb_max.inputs[0])
    nt.links.new(splash_map.outputs["Result"], comb_max.inputs[1])

    final_dirt = nt.nodes.new("ShaderNodeMath")
    final_dirt.operation = "MULTIPLY"
    final_dirt.use_clamp = True
    nt.links.new(comb_max.outputs["Value"], final_dirt.inputs[0])
    nt.links.new(noise_boost.outputs["Result"], final_dirt.inputs[1])

    nt.links.new(final_dirt.outputs["Value"], emit.inputs["Color"])
    nt.links.new(emit.outputs["Emission"], out_node.inputs["Surface"])

    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bake_img
    nt.nodes.active = tex
    tex.select = True
    return mat


def _run_emit_bake(
    obj: bpy.types.Object,
    temp_mat: bpy.types.Material,
    uv1_name: str,
    samples: int,
    margin: int,
) -> None:
    scene = bpy.context.scene
    scene.cycles.samples = max(1, int(samples))

    if len(obj.data.materials) == 0:
        obj.data.materials.append(temp_mat)
    else:
        for i in range(len(obj.data.materials)):
            obj.data.materials[i] = temp_mat

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    bpy.ops.object.bake(
        type="EMIT",
        uv_layer=uv1_name,
        margin=int(margin),
        use_clear=True,
    )


def bake_ao_curvature_dirt(
    obj: bpy.types.Object,
    out_mask_path: Path | str,
    mode: str = "self",
    resolution: int | None = None,
    uv1_name: str = "UVMap_AO",
    ao_samples: int = 12,
    ao_distance: float = 0.65,
    aux_samples: int = 6,
    margin: int = 8,
    wire_gltf_occlusion: bool = True,
    target_material_indices: list[int] | None = None,
) -> dict:
    """Bake 3 Cycles GPU channels on ``UVMap_AO`` and pack into an 8-bit PNG ``(R=AO, G=Curvature, B=Dirt)``.

    Args:
        obj: Target mesh object (must have ``uv1_name`` UV layer).
        out_mask_path: Output PNG path.
        mode: ``'self'`` (isolates object for self-occlusion) or ``'scene'`` (includes surrounding scene).
        resolution: Optional power-of-2 override; otherwise chosen adaptively by physical surface area.
        wire_gltf_occlusion: If True, wires R-channel of baked mask into ``glTF Material Output`` ``Occlusion``.
        target_material_indices: Optional list of material slot indices to receive glTF Occlusion wiring
            (defaults to all opaque/non-emissive slots).
    """
    if obj.type != "MESH" or obj.data is None:
        raise TypeError(f"bake_ao_curvature_dirt expects a MESH object, got {obj.type!r}")
    if uv1_name not in obj.data.uv_layers:
        raise ValueError(f"UV layer {uv1_name!r} missing on {obj.name!r}; run ensure_dual_uvs() first.")
    if mode not in ("self", "scene"):
        raise ValueError(f"Bake mode must be 'self' or 'scene', got {mode!r}")

    out_path = Path(out_mask_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    scene = bpy.context.scene
    gpu_info = configure_cycles_gpu(scene=scene, samples=ao_samples, use_denoising=False)

    area_m2 = compute_surface_area_m2(obj)
    res = choose_bake_resolution(area_m2, override=resolution)
    only_local = mode == "self"

    # Save original scene render visibility and object materials
    orig_mats = list(obj.data.materials)
    had_no_mats = len(orig_mats) == 0
    orig_hide_render = {o: o.hide_render for o in bpy.data.objects}
    orig_samples = scene.cycles.samples
    orig_denoise = scene.cycles.use_denoising

    if only_local:
        for o in bpy.data.objects:
            o.hide_render = o != obj
    else:
        obj.hide_render = False

    img_ao = bpy.data.images.new("_BakeBuf_AO", width=res, height=res, alpha=False, float_buffer=True)
    img_curv = bpy.data.images.new("_BakeBuf_Curv", width=res, height=res, alpha=False, float_buffer=True)
    img_dirt = bpy.data.images.new("_BakeBuf_Dirt", width=res, height=res, alpha=False, float_buffer=True)

    mat_ao = _build_ao_bake_material(img_ao, only_local=only_local, distance=ao_distance, samples=8)
    mat_curv = _build_curvature_bake_material(img_curv, bevel_radius=0.025)
    mat_dirt = _build_dirt_bake_material(img_dirt, only_local=only_local, splash_height_m=0.95)

    t0 = time.perf_counter()
    try:
        scene.cycles.use_denoising = False
        _run_emit_bake(obj, mat_ao, uv1_name, samples=ao_samples, margin=margin)
        _run_emit_bake(obj, mat_curv, uv1_name, samples=aux_samples, margin=margin)
        _run_emit_bake(obj, mat_dirt, uv1_name, samples=aux_samples, margin=margin)

        # Pack float buffers -> single 8-bit PNG (R=AO, G=Curvature, B=Dirt, A=1.0)
        n_pix = res * res
        buf_ao = np.empty(n_pix * 4, dtype=np.float32)
        buf_curv = np.empty(n_pix * 4, dtype=np.float32)
        buf_dirt = np.empty(n_pix * 4, dtype=np.float32)
        img_ao.pixels.foreach_get(buf_ao)
        img_curv.pixels.foreach_get(buf_curv)
        img_dirt.pixels.foreach_get(buf_dirt)

        r_chan = np.clip(buf_ao[0::4], 0.0, 1.0)
        g_chan = np.clip(buf_curv[0::4], 0.0, 1.0)
        b_chan = np.clip(buf_dirt[0::4], 0.0, 1.0)

        packed = np.ones((n_pix, 4), dtype=np.float32)
        packed[:, 0] = r_chan
        packed[:, 1] = g_chan
        packed[:, 2] = b_chan

        mask_img = bpy.data.images.new(out_path.stem, width=res, height=res, alpha=False, float_buffer=False)
        mask_img.colorspace_settings.name = "Non-Color"
        mask_img.pixels.foreach_set(packed.ravel())
        mask_img.filepath_raw = str(out_path)
        mask_img.file_format = "PNG"
        mask_img.save()

        # Reload saved file cleanly so glTF exporter sees exact on-disk PNG
        bpy.data.images.remove(mask_img)
        loaded_mask = bpy.data.images.load(str(out_path), check_existing=False)
        loaded_mask.colorspace_settings.name = "Non-Color"
        loaded_mask.pack()

        channel_stats = {
            "R_ao": {"min": float(r_chan.min()), "mean": float(r_chan.mean()), "max": float(r_chan.max())},
            "G_curvature": {"min": float(g_chan.min()), "mean": float(g_chan.mean()), "max": float(g_chan.max())},
            "B_dirt": {"min": float(b_chan.min()), "mean": float(b_chan.mean()), "max": float(b_chan.max())},
        }
    finally:
        # Restore materials & visibility
        if had_no_mats:
            obj.data.materials.clear()
        else:
            for i, m in enumerate(orig_mats):
                obj.data.materials[i] = m
        for o, hr in orig_hide_render.items():
            try:
                o.hide_render = hr
            except ReferenceError:
                pass
        scene.cycles.samples = orig_samples
        scene.cycles.use_denoising = orig_denoise

        for tmp_m in (mat_ao, mat_curv, mat_dirt):
            if tmp_m.users == 0:
                bpy.data.materials.remove(tmp_m)
        for tmp_i in (img_ao, img_curv, img_dirt):
            bpy.data.images.remove(tmp_i)

    elapsed = time.perf_counter() - t0

    wired_materials: list[str] = []
    if wire_gltf_occlusion:
        for idx, mat in enumerate(obj.data.materials):
            if mat is None:
                continue
            if target_material_indices is not None and idx not in target_material_indices:
                continue
            wire_gltf_occlusion_mask(mat, loaded_mask, uv1_name=uv1_name)
            wired_materials.append(mat.name)

    return {
        "mask_path": str(out_path),
        "mask_image_name": loaded_mask.name,
        "resolution": res,
        "bake_seconds": round(elapsed, 3),
        "area_m2": round(area_m2, 3),
        "mode": mode,
        "gpu_backend": gpu_info["backend"],
        "wired_materials": wired_materials,
        "channel_stats": channel_stats,
    }
