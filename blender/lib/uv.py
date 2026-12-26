"""Dual-UV channel generator for Blender 5.3.1 -> glTF 2.0 (UV0 real-world PBR + UV1 non-overlapping bake atlas)."""

from __future__ import annotations

import math

import bmesh
import bpy


def _project_real_world_box_uv0(mesh: bpy.types.Mesh, uv_name: str, tile_meters: float) -> None:
    """Assign deterministic physical meter-scale cubic/box UVs onto ``uv_name``."""
    scale = 1.0 / max(float(tile_meters), 1e-4)
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.faces.ensure_lookup_table()

    uv_layer = bm.loops.layers.uv.get(uv_name)
    if uv_layer is None:
        uv_layer = bm.loops.layers.uv.new(uv_name)

    for face in bm.faces:
        n = face.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        if az >= ax and az >= ay:
            # Top/bottom horizontal surfaces -> project onto XY
            for loop in face.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * scale, co.y * scale)
        elif ax >= ay:
            # X-facing surfaces -> project onto YZ
            sign = 1.0 if n.x >= 0.0 else -1.0
            for loop in face.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.y * sign * scale, co.z * scale)
        else:
            # Y-facing surfaces -> project onto XZ
            sign = 1.0 if n.y < 0.0 else -1.0
            for loop in face.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * sign * scale, co.z * scale)

    bm.to_mesh(mesh)
    bm.free()


def ensure_dual_uvs(
    obj: bpy.types.Object,
    real_world_tile_m: float = 1.0,
    ao_angle_limit_deg: float = 66.0,
    ao_island_margin: float = 0.03,
    uv0_name: str = "UVMap",
    uv1_name: str = "UVMap_AO",
) -> dict:
    """Ensure ``obj`` has two clean UV layers for glTF 2.0 export:

    - ``UVMap`` (index 0 -> ``TEXCOORD_0``): real-world meter-scaled box UVs so
      Poly Haven PBR textures tile at exact physical scale.
    - ``UVMap_AO`` (index 1 -> ``TEXCOORD_1``): non-overlapping Smart UV Project
      atlas with crisp island margin for Cycles AO / Curvature / Dirt baking.
    """
    if obj.type != "MESH" or obj.data is None:
        raise TypeError(f"ensure_dual_uvs expects a MESH object, got {obj.type!r}")

    mesh: bpy.types.Mesh = obj.data

    # Ensure UV0 exists at index 0
    if len(mesh.uv_layers) == 0:
        uv0 = mesh.uv_layers.new(name=uv0_name)
    else:
        uv0 = mesh.uv_layers[0]
        uv0.name = uv0_name

    # Ensure UV1 exists at index 1
    uv1 = mesh.uv_layers.get(uv1_name)
    if uv1 is None:
        uv1 = mesh.uv_layers.new(name=uv1_name)

    # Remove any stray extra UV layers beyond UV0/UV1 to keep glTF compact
    for extra in list(mesh.uv_layers):
        if extra.name not in (uv0_name, uv1_name):
            mesh.uv_layers.remove(extra)

    # Step 1: Deterministic physical meter-scale UV0
    _project_real_world_box_uv0(mesh, uv0_name, real_world_tile_m)

    # Step 2: Non-overlapping Smart UV Project on UV1 (UVMap_AO)
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj

    uv1 = mesh.uv_layers[uv1_name]
    mesh.uv_layers.active = uv1
    mesh.uv_layers.active_index = mesh.uv_layers.find(uv1_name)

    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(
        angle_limit=math.radians(float(ao_angle_limit_deg)),
        island_margin=float(ao_island_margin),
        area_weight=0.0,
        correct_aspect=True,
        scale_to_bounds=True,
    )
    bpy.ops.object.mode_set(mode="OBJECT")

    # Restore UV0 as active render UV so default PBR sampling reads UV0
    uv0 = mesh.uv_layers[uv0_name]
    mesh.uv_layers.active = uv0
    uv0.active_render = True

    return {
        "object": obj.name,
        "uv0": uv0_name,
        "uv1": uv1_name,
        "uv_count": len(mesh.uv_layers),
        "real_world_tile_m": float(real_world_tile_m),
        "polygons": len(mesh.polygons),
    }
