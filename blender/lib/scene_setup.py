"""Safe background-only scene initialization for Blender 5.3.1."""

from __future__ import annotations

import bpy

from .gpu_setup import configure_cycles_gpu


def _clear_collection_recursive(collection: bpy.types.Collection) -> None:
    for obj in list(collection.objects):
        collection.objects.unlink(obj)
    for child in list(collection.children):
        _clear_collection_recursive(child)
        collection.children.unlink(child)
        if child.users == 0:
            bpy.data.collections.remove(child)


def reset_scene(
    view_transform: str = "AgX",
    look: str = "None",
    exposure: float = 0.0,
    configure_gpu: bool = True,
    samples: int = 64,
) -> dict:
    """Reset the active scene cleanly in headless ``-b`` background mode.

    Raises ``RuntimeError`` if invoked in interactive GUI / MCP mode so user
    scenes and factory settings are never clobbered.
    """
    if not bpy.app.background:
        raise RuntimeError(
            "reset_scene() is forbidden in interactive GUI/MCP mode "
            "(bpy.app.background is False). Run Blender with -b/--background."
        )

    scene = bpy.context.scene

    # Ensure we are in Object mode if any object is active
    try:
        if bpy.context.active_object is not None and bpy.context.active_object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
    except Exception:
        pass

    # Unlink and remove all scene objects & child collections
    _clear_collection_recursive(scene.collection)

    for obj in list(bpy.data.objects):
        bpy.data.objects.remove(obj, do_unlink=True)

    # Purge unused datablocks so previous builds never leak across runs
    datablock_collections = (
        bpy.data.meshes,
        bpy.data.materials,
        bpy.data.textures,
        bpy.data.images,
        bpy.data.lights,
        bpy.data.cameras,
        bpy.data.curves,
        bpy.data.node_groups,
        bpy.data.collections,
    )
    for data_col in datablock_collections:
        for block in list(data_col):
            if block.users == 0:
                try:
                    data_col.remove(block)
                except Exception:
                    pass

    # Metric 1:1 physical meter scale
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.length_unit = "METERS"
    scene.unit_settings.scale_length = 1.0

    # Clean neutral World
    if scene.world is None:
        world = bpy.data.worlds.new("ParisPipelineWorld")
        scene.world = world
    else:
        world = scene.world
    if getattr(world, "node_tree", None) is None:
        world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (0.18, 0.22, 0.28, 1.0)
    bg.inputs["Strength"].default_value = 1.0
    out_w = nt.nodes.new("ShaderNodeOutputWorld")
    nt.links.new(bg.outputs["Background"], out_w.inputs["Surface"])

    # Color management (AgX preferred, fallback Standard)
    scene.display_settings.display_device = "sRGB"
    applied_vt = view_transform
    for vt_candidate in (view_transform, "AgX", "Standard"):
        try:
            scene.view_settings.view_transform = vt_candidate
            applied_vt = vt_candidate
            break
        except Exception:
            continue
    try:
        scene.view_settings.look = look
    except Exception:
        pass
    scene.view_settings.exposure = float(exposure)
    scene.view_settings.gamma = 1.0

    gpu_report = None
    if configure_gpu:
        gpu_report = configure_cycles_gpu(scene=scene, samples=samples)

    return {
        "scene": scene.name,
        "units": f"{scene.unit_settings.system}/{scene.unit_settings.length_unit}",
        "scale_length": scene.unit_settings.scale_length,
        "view_transform": applied_vt,
        "gpu": gpu_report,
    }
