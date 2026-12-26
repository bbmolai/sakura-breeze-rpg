"""End-to-end Blender -> GLB (export_yup=True) -> Three.js coordinate roundtrip test.

Run with:
    E:\blender\blender.exe -b -P blender/tests/test_coords.py

Creates asymmetric test meshes placed at arbitrary Three.js (+Y up) world
positions and 3D quaternions, exports ``blender/work/coord_test.glb``, parses
the GLB JSON + binary vertex buffers in pure Python, transforms exported mesh
vertices through the exported glTF node hierarchy, and asserts exact match
against expected Three.js world-space vertex positions (< 1e-4 m).
"""

from __future__ import annotations

import json
import math
import os
import struct
import sys
from pathlib import Path

import bmesh
import bpy

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from blender.lib.coords import (
    apply_three_transform,
    blender_quat_to_three,
    blender_size_to_three,
    blender_to_three,
    three_quat_to_blender,
    three_size_to_blender,
    three_to_blender,
)
from blender.lib.scene_setup import reset_scene


def _quat_from_axis_angle_three(axis: tuple[float, float, float], angle_rad: float) -> tuple[float, float, float, float]:
    ax, ay, az = axis
    length = math.sqrt(ax * ax + ay * ay + az * az)
    ax, ay, az = ax / length, ay / length, az / length
    s = math.sin(angle_rad * 0.5)
    c = math.cos(angle_rad * 0.5)
    return (ax * s, ay * s, az * s, c)


def _quat_mul_three(q1, q2):
    x1, y1, z1, w1 = q1
    x2, y2, z2, w2 = q2
    return (
        w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
        w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2,
        w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2,
        w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2,
    )


def _rotate_vec_by_quat_three(v: tuple[float, float, float], q: tuple[float, float, float, float]) -> tuple[float, float, float]:
    qx, qy, qz, qw = q
    vx, vy, vz = v
    # t = 2 * cross(q.xyz, v)
    tx = 2.0 * (qy * vz - qz * vy)
    ty = 2.0 * (qz * vx - qx * vz)
    tz = 2.0 * (qx * vy - qy * vx)
    # v' = v + qw * t + cross(q.xyz, t)
    return (
        vx + qw * tx + (qy * tz - qz * ty),
        vy + qw * ty + (qz * tx - qx * tz),
        vz + qw * tz + (qx * ty - qy * tx),
    )


def _create_asymmetric_test_mesh(name: str, local_three_verts: list[tuple[float, float, float]]) -> bpy.types.Object:
    """Build a closed asymmetric tetrahedron/wedge whose vertices are specified in Three.js local space."""
    mesh = bpy.data.meshes.new(f"{name}_Mesh")
    bm = bmesh.new()
    bverts = [bm.verts.new(three_to_blender(v)) for v in local_three_verts]
    bm.verts.ensure_lookup_table()
    # Closed convex hull from the 5 asymmetric points
    bmesh.ops.convex_hull(bm, input=bverts)
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _parse_glb(path: Path) -> tuple[dict, bytes]:
    with open(path, "rb") as f:
        header = f.read(12)
        magic, version, total_len = struct.unpack("<4sII", header)
        if magic != b"glTF" or version != 2:
            raise AssertionError(f"Invalid GLB header: {magic!r}, v={version}")

        json_len, json_type = struct.unpack("<II", f.read(8))
        if json_type != 0x4E4F534A:  # JSON
            raise AssertionError("Missing JSON chunk")
        gltf = json.loads(f.read(json_len).decode("utf-8"))

        bin_len, bin_type = struct.unpack("<II", f.read(8))
        if bin_type != 0x004E4942:  # BIN
            raise AssertionError("Missing BIN chunk")
        bin_data = f.read(bin_len)
        return gltf, bin_data


def _read_vec3_accessor(gltf: dict, bin_data: bytes, accessor_idx: int) -> list[tuple[float, float, float]]:
    acc = gltf["accessors"][accessor_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    byte_offset = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", 12)
    count = acc["count"]
    out = []
    for i in range(count):
        off = byte_offset + i * stride
        out.append(struct.unpack_from("<3f", bin_data, off))
    return out


def _compose_trs_transform(node: dict, v: tuple[float, float, float]) -> tuple[float, float, float]:
    if "matrix" in node:
        m = node["matrix"]  # column-major 4x4
        x, y, z = v
        return (
            m[0] * x + m[4] * y + m[8] * z + m[12],
            m[1] * x + m[5] * y + m[9] * z + m[13],
            m[2] * x + m[6] * y + m[10] * z + m[14],
        )
    sx, sy, sz = node.get("scale", [1.0, 1.0, 1.0])
    q = tuple(node.get("rotation", [0.0, 0.0, 0.0, 1.0]))
    tx, ty, tz = node.get("translation", [0.0, 0.0, 0.0])
    vs = (v[0] * sx, v[1] * sy, v[2] * sz)
    vr = _rotate_vec_by_quat_three(vs, q)
    return (vr[0] + tx, vr[1] + ty, vr[2] + tz)


def _mat4_mul(a: list[float], b: list[float]) -> list[float]:
    # Column-major 4x4 matrix multiply: a * b
    out = [0.0] * 16
    for col in range(4):
        for row in range(4):
            out[col * 4 + row] = sum(a[k * 4 + row] * b[col * 4 + k] for k in range(4))
    return out


def _node_local_mat4(node: dict) -> list[float]:
    if "matrix" in node:
        return list(node["matrix"])
    sx, sy, sz = node.get("scale", [1.0, 1.0, 1.0])
    qx, qy, qz, qw = node.get("rotation", [0.0, 0.0, 0.0, 1.0])
    tx, ty, tz = node.get("translation", [0.0, 0.0, 0.0])
    xx, yy, zz = qx * qx, qy * qy, qz * qz
    xy, xz, yz = qx * qy, qx * qz, qy * qz
    wx, wy, wz = qw * qx, qw * qy, qw * qz
    # Column-major
    return [
        (1.0 - 2.0 * (yy + zz)) * sx,
        (2.0 * (xy + wz)) * sx,
        (2.0 * (xz - wy)) * sx,
        0.0,
        (2.0 * (xy - wz)) * sy,
        (1.0 - 2.0 * (xx + zz)) * sy,
        (2.0 * (yz + wx)) * sy,
        0.0,
        (2.0 * (xz + wy)) * sz,
        (2.0 * (yz - wx)) * sz,
        (1.0 - 2.0 * (xx + yy)) * sz,
        0.0,
        tx,
        ty,
        tz,
        1.0,
    ]


def _compute_world_matrices(gltf: dict) -> dict[int, list[float]]:
    nodes = gltf.get("nodes", [])
    parent_of: dict[int, int] = {}
    for idx, n in enumerate(nodes):
        for child_idx in n.get("children", []):
            parent_of[child_idx] = idx

    world: dict[int, list[float]] = {}

    def get_world(idx: int) -> list[float]:
        if idx in world:
            return world[idx]
        local = _node_local_mat4(nodes[idx])
        if idx in parent_of:
            m = _mat4_mul(get_world(parent_of[idx]), local)
        else:
            m = local
        world[idx] = m
        return m

    for i in range(len(nodes)):
        get_world(i)
    return world


def _apply_mat4(m: list[float], v: tuple[float, float, float]) -> tuple[float, float, float]:
    x, y, z = v
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def run_coord_test() -> dict:
    # 1. Pure algebraic roundtrip checks
    sample_vecs = [
        (0.0, 0.0, 0.0),
        (16.0, 0.0, 20.0),
        (-12.6, 19.16, 8.0),
        (3.14159, -1.15, 73.2),
    ]
    for v in sample_vecs:
        rt = blender_to_three(three_to_blender(v))
        for a, b in zip(v, rt):
            assert abs(a - b) < 1e-12, f"Vector roundtrip mismatch: {v} != {rt}"

    for s in [(2.4, 7.4, 1.8), (0.19, 5.21, 0.24)]:
        assert blender_size_to_three(three_size_to_blender(s)) == s

    test_cases = [
        {
            "name": "CoordTest_ParvisLamp",
            "pos_three": (16.0, 0.0, 20.0),
            "quat_three": _quat_from_axis_angle_three((0.0, 1.0, 0.0), math.radians(37.5)),
        },
        {
            "name": "CoordTest_CathedralPier",
            "pos_three": (-12.6, 4.06, 8.0),
            "quat_three": _quat_mul_three(
                _quat_from_axis_angle_three((0.0, 1.0, 0.0), math.radians(-115.0)),
                _quat_from_axis_angle_three((1.0, 0.0, 0.0), math.radians(23.0)),
            ),
        },
        {
            "name": "CoordTest_Compound3DRot",
            "pos_three": (-4.3, 1.65, 60.0),
            "quat_three": _quat_mul_three(
                _quat_mul_three(
                    _quat_from_axis_angle_three((0.0, 0.0, 1.0), math.radians(48.0)),
                    _quat_from_axis_angle_three((1.0, 0.0, 0.0), math.radians(-31.0)),
                ),
                _quat_from_axis_angle_three((0.0, 1.0, 0.0), math.radians(142.0)),
            ),
        },
    ]

    for tc in test_cases:
        qt = tc["quat_three"]
        qb = three_quat_to_blender(qt)
        qt_rt = blender_quat_to_three(qb)
        # Compare q and -q equivalence
        dot = sum(a * b for a, b in zip(qt, qt_rt))
        assert abs(abs(dot) - 1.0) < 1e-12, f"Quat roundtrip failed for {tc['name']}: dot={dot}"

    # 2. Full Blender -> GLB export_yup=True -> binary vertex check
    reset_scene(configure_gpu=False)

    # Asymmetric 5-vertex test shape in Three.js local space (unique lengths along X, Y, Z)
    local_three_verts = [
        (-0.35, 0.0, -0.15),
        (0.85, 0.0, -0.15),
        (0.10, 0.0, 0.60),
        (0.05, 1.75, -0.05),
        (0.45, 0.90, 0.25),
    ]

    expected_world_verts: dict[str, list[tuple[float, float, float]]] = {}
    for tc in test_cases:
        obj = _create_asymmetric_test_mesh(tc["name"], local_three_verts)
        apply_three_transform(obj, position=tc["pos_three"], quaternion=tc["quat_three"])

        px, py, pz = tc["pos_three"]
        qt = tc["quat_three"]
        expected = []
        for lv in local_three_verts:
            rv = _rotate_vec_by_quat_three(lv, qt)
            expected.append((rv[0] + px, rv[1] + py, rv[2] + pz))
        expected_world_verts[tc["name"]] = expected

    out_glb = REPO_ROOT / "blender" / "work" / "coord_test.glb"
    out_glb.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(out_glb),
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_texcoords=False,
        export_normals=True,
        export_materials="NONE",
    )

    gltf, bin_data = _parse_glb(out_glb)
    world_mats = _compute_world_matrices(gltf)

    max_err = 0.0
    checked_objects = 0

    for node_idx, node in enumerate(gltf.get("nodes", [])):
        name = node.get("name")
        if name not in expected_world_verts:
            continue
        mesh_idx = node.get("mesh")
        assert mesh_idx is not None, f"Node {name} missing mesh"
        prim = gltf["meshes"][mesh_idx]["primitives"][0]
        pos_acc = prim["attributes"]["POSITION"]
        local_exported = _read_vec3_accessor(gltf, bin_data, pos_acc)
        wm = world_mats[node_idx]
        exported_world = [_apply_mat4(wm, v) for v in local_exported]

        # Every expected Three.js world vertex must match an exported world vertex to < 1e-4 m
        for exp_v in expected_world_verts[name]:
            nearest = min(
                math.sqrt(
                    (ev[0] - exp_v[0]) ** 2 + (ev[1] - exp_v[1]) ** 2 + (ev[2] - exp_v[2]) ** 2
                )
                for ev in exported_world
            )
            max_err = max(max_err, nearest)
            assert nearest < 1e-4, (
                f"[{name}] Coordinate mismatch {nearest:.6f}m >= 1e-4m! "
                f"Expected {exp_v}, exported sample {exported_world[:3]}"
            )
        checked_objects += 1

    assert checked_objects == len(test_cases), (
        f"Expected {len(test_cases)} test nodes in GLB, found {checked_objects}"
    )

    result = {
        "passed": True,
        "checked_objects": checked_objects,
        "max_error_meters": max_err,
        "threshold_meters": 1e-4,
        "glb_path": str(out_glb),
    }
    print(f"[test_coords] PASS — {checked_objects} asymmetric 3D objects verified, max_err={max_err:.2e} m (< 1e-4 m)")
    return result


if __name__ == "__main__":
    run_coord_test()
