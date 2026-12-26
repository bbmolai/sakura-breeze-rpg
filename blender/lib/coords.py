"""Exact right-handed coordinate conversions between Three.js (+Y up) and Blender (+Z up).

Matches Blender's glTF 2.0 exporter with ``export_yup=True``:
    Blender (xb, yb, zb)  --[R_{-90, X}]-->  glTF / Three.js (xb, zb, -yb)
    Three.js (xt, yt, zt) --[R_{+90, X}]-->  Blender         (xt, -zt, yt)

For rotations of objects whose local mesh is built upright in Blender (+Z up):
    R_blender = M_{T->B} * R_three * M_{B->T}
which conjugates the Three.js quaternion (qx, qy, qz, qw) by R_{+90, X}:
    q_blender = (w, x, y, z) = (qw, qx, -qz, qy)
    q_three   = (x, y, z, w) = (xb, zb, -yb, wb)
"""

from __future__ import annotations

import math
from typing import Iterable, Sequence

try:
    from mathutils import Quaternion as _BlenderQuaternion
    from mathutils import Vector as _BlenderVector
except ImportError:  # pragma: no cover - usable in plain Python tests too
    _BlenderQuaternion = None
    _BlenderVector = None


def _unpack_vec3(v: Sequence[float] | float, y: float | None = None, z: float | None = None) -> tuple[float, float, float]:
    if y is None and z is None:
        if isinstance(v, Iterable):
            vals = tuple(float(c) for c in v)
            if len(vals) != 3:
                raise ValueError(f"Expected 3 components, got {len(vals)}")
            return vals[0], vals[1], vals[2]
        raise TypeError("Provide either (x, y, z) or a 3-element iterable.")
    return float(v), float(y), float(z)


def three_to_blender(
    x: Sequence[float] | float,
    y: float | None = None,
    z: float | None = None,
) -> tuple[float, float, float]:
    """Convert a Three.js (+Y up) position/vector ``(x, y, z)`` to Blender (+Z up) ``(x, -z, y)``."""
    xt, yt, zt = _unpack_vec3(x, y, z)
    return (xt, -zt, yt)


def blender_to_three(
    xb: Sequence[float] | float,
    yb: float | None = None,
    zb: float | None = None,
) -> tuple[float, float, float]:
    """Convert a Blender (+Z up) position/vector ``(xb, yb, zb)`` to Three.js (+Y up) ``(xb, zb, -yb)``."""
    x, y, z = _unpack_vec3(xb, yb, zb)
    return (x, z, -y)


def three_size_to_blender(
    sx: Sequence[float] | float,
    sy: float | None = None,
    sz: float | None = None,
) -> tuple[float, float, float]:
    """Convert unsigned dimensions / half-extents from Three.js ``(sx, sy, sz)`` to Blender ``(sx, sz, sy)``."""
    x, y, z = _unpack_vec3(sx, sy, sz)
    return (abs(x), abs(z), abs(y))


def blender_size_to_three(
    sxb: Sequence[float] | float,
    syb: float | None = None,
    szb: float | None = None,
) -> tuple[float, float, float]:
    """Convert unsigned dimensions / half-extents from Blender ``(sx, sy, sz)`` to Three.js ``(sx, sz, sy)``."""
    x, y, z = _unpack_vec3(sxb, syb, szb)
    return (abs(x), abs(z), abs(y))


def three_quat_to_blender(
    qx: Sequence[float] | float,
    qy: float | None = None,
    qz: float | None = None,
    qw: float | None = None,
    as_mathutils: bool = False,
):
    """Convert a Three.js quaternion ``(qx, qy, qz, qw)`` to Blender ``(w, x, y, z)``.

    Conjugates the rotation by ``R_{+90deg, X}`` so that a Blender object oriented
    with this quaternion and exported via ``export_yup=True`` yields the exact
    Three.js world orientation ``(qx, qy, qz, qw)``.
    """
    if qy is None and qz is None and qw is None:
        vals = tuple(float(c) for c in qx)  # type: ignore[arg-type]
        if len(vals) != 4:
            raise ValueError(f"Expected 4 quaternion components (qx, qy, qz, qw), got {len(vals)}")
        x, y, z, w = vals
    else:
        x, y, z, w = float(qx), float(qy), float(qz), float(qw)  # type: ignore[arg-type]

    norm = math.sqrt(x * x + y * y + z * z + w * w)
    if norm > 1e-12:
        x, y, z, w = x / norm, y / norm, z / norm, w / norm
    else:
        x, y, z, w = 0.0, 0.0, 0.0, 1.0

    # Blender quaternion order is (w, x, y, z)
    qb = (w, x, -z, y)
    if as_mathutils and _BlenderQuaternion is not None:
        return _BlenderQuaternion(qb)
    return qb


def blender_quat_to_three(
    qw: Sequence[float] | float,
    qx: float | None = None,
    qy: float | None = None,
    qz: float | None = None,
) -> tuple[float, float, float, float]:
    """Convert a Blender quaternion ``(w, x, y, z)`` (or ``mathutils.Quaternion``)
    back to Three.js ``(qx, qy, qz, qw)``.
    """
    if qx is None and qy is None and qz is None:
        if hasattr(qw, "w") and hasattr(qw, "x") and hasattr(qw, "y") and hasattr(qw, "z"):
            w, x, y, z = float(qw.w), float(qw.x), float(qw.y), float(qw.z)  # type: ignore[union-attr]
        else:
            vals = tuple(float(c) for c in qw)  # type: ignore[arg-type]
            if len(vals) != 4:
                raise ValueError(f"Expected 4 quaternion components (w, x, y, z), got {len(vals)}")
            w, x, y, z = vals
    else:
        w, x, y, z = float(qw), float(qx), float(qy), float(qz)  # type: ignore[arg-type]

    norm = math.sqrt(w * w + x * x + y * y + z * z)
    if norm > 1e-12:
        w, x, y, z = w / norm, x / norm, y / norm, z / norm
    else:
        w, x, y, z = 1.0, 0.0, 0.0, 0.0

    # Three.js quaternion order is (qx, qy, qz, qw)
    return (x, z, -y, w)


def three_yaw_to_blender_z(yaw_rad: float) -> float:
    """Yaw around Three.js +Y equals rotation around Blender +Z with identical sign."""
    return float(yaw_rad)


def apply_three_transform(
    obj,
    position: Sequence[float] = (0.0, 0.0, 0.0),
    quaternion: Sequence[float] | None = None,
    yaw_rad: float | None = None,
) -> None:
    """Apply a Three.js world position and rotation directly onto a Blender object."""
    obj.location = three_to_blender(position)
    if quaternion is not None:
        obj.rotation_mode = "QUATERNION"
        obj.rotation_quaternion = three_quat_to_blender(quaternion, as_mathutils=True)
    elif yaw_rad is not None:
        obj.rotation_mode = "XYZ"
        obj.rotation_euler = (0.0, 0.0, three_yaw_to_blender_z(yaw_rad))
