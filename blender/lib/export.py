"""GLB 2.0 exporter, packed RGB occlusion mask preservation, gltf-transform compression, and binary inspector."""

from __future__ import annotations

import json
import os
import shutil
import struct
import subprocess
from pathlib import Path
from typing import Iterable

import bpy

REPO_ROOT = Path(__file__).resolve().parents[2]
TMP_COMPRESS_DIR = REPO_ROOT / "blender" / "work" / "tmp_compress"

SINGLE_GLB_BUDGET_MB = 25.0
TOTAL_ASSETS_BUDGET_MB = 150.0


def _read_glb(path: Path) -> tuple[dict, bytes]:
    with open(path, "rb") as f:
        header = f.read(12)
        if len(header) < 12:
            raise ValueError(f"Truncated GLB header in {path}")
        magic, version, _ = struct.unpack("<4sII", header)
        if magic != b"glTF" or version != 2:
            raise ValueError(f"Not a GLB 2.0 file: {path}")

        json_len, json_type = struct.unpack("<II", f.read(8))
        if json_type != 0x4E4F534A:
            raise ValueError(f"Missing JSON chunk in {path}")
        gltf = json.loads(f.read(json_len).decode("utf-8"))

        bin_hdr = f.read(8)
        if len(bin_hdr) == 8:
            bin_len, bin_type = struct.unpack("<II", bin_hdr)
            if bin_type != 0x004E4942:
                raise ValueError(f"Unexpected second chunk type in {path}")
            bin_data = f.read(bin_len)
        else:
            bin_data = b""
        return gltf, bin_data


def _write_glb(path: Path, gltf: dict, bin_data: bytes) -> None:
    json_bytes = json.dumps(gltf, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_chunk = json_bytes + (b" " * json_pad)

    bin_pad = (4 - (len(bin_data) % 4)) % 4
    bin_chunk = bin_data + (b"\x00" * bin_pad)

    total_len = 12 + 8 + len(json_chunk) + (8 + len(bin_chunk) if len(bin_chunk) > 0 else 0)
    with open(path, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, total_len))
        f.write(struct.pack("<II", len(json_chunk), 0x4E4F534A))
        f.write(json_chunk)
        if len(bin_chunk) > 0:
            f.write(struct.pack("<II", len(bin_chunk), 0x004E4942))
            f.write(bin_chunk)


def patch_glb_occlusion_mask(glb_path: Path, mask_png_path: Path) -> bool:
    """Ensure every material with ``occlusionTexture`` in ``glb_path`` points to a dedicated
    image containing the full packed 8-bit RGB ``(R=AO, G=Curvature, B=Dirt)`` PNG.

    Handles both cases:
    - If ``occlusionTexture`` already has a dedicated image, replaces its bufferView bytes in-place.
    - If Blender's ``io_scene_gltf2`` auto-merged ``occlusionTexture`` with ``metallicRoughnessTexture``
      (because both textures had identical dimensions), cleanly splits out a new dedicated
      bufferView + image + texture for ``occlusionTexture`` (preserving ``texCoord: 1``) while
      leaving ``metallicRoughnessTexture`` untouched on ``texCoord: 0``!
    """
    if not mask_png_path.exists():
        return False

    gltf, bin_data = _read_glb(glb_path)
    materials = gltf.get("materials", [])
    textures = gltf.get("textures", [])
    images = gltf.get("images", [])
    buffer_views = gltf.get("bufferViews", [])
    if not materials or not textures or not images or not buffer_views:
        return False

    occ_mats = [m for m in materials if isinstance(m.get("occlusionTexture"), dict) and "index" in m["occlusionTexture"]]
    if not occ_mats:
        return False

    other_image_indices: set[int] = set()

    def _collect_tex(tex_info, target_set):
        if isinstance(tex_info, dict) and "index" in tex_info:
            ti = tex_info["index"]
            if 0 <= ti < len(textures) and "source" in textures[ti]:
                target_set.add(textures[ti]["source"])

    for mat in materials:
        pbr = mat.get("pbrMetallicRoughness", {})
        _collect_tex(pbr.get("baseColorTexture"), other_image_indices)
        _collect_tex(pbr.get("metallicRoughnessTexture"), other_image_indices)
        _collect_tex(mat.get("normalTexture"), other_image_indices)
        _collect_tex(mat.get("emissiveTexture"), other_image_indices)

    mask_bytes = mask_png_path.read_bytes()

    # Check whether occlusionTexture currently uses a dedicated image or shares an ORM image
    dedicated_occ_bvs: set[int] = set()
    needs_split_mats: list[dict] = []

    for mat in occ_mats:
        ti = mat["occlusionTexture"]["index"]
        img_idx = textures[ti].get("source")
        if img_idx is not None and img_idx not in other_image_indices and "bufferView" in images[img_idx]:
            dedicated_occ_bvs.add(images[img_idx]["bufferView"])
            images[img_idx]["mimeType"] = "image/png"
            images[img_idx]["name"] = mask_png_path.stem
        else:
            needs_split_mats.append(mat)

    # Rebuild BIN buffer cleanly with 4-byte aligned bufferViews
    new_bin = bytearray()
    for bv_idx, bv in enumerate(buffer_views):
        pad = (4 - (len(new_bin) % 4)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)

        old_off = bv.get("byteOffset", 0)
        old_len = bv["byteLength"]
        new_off = len(new_bin)
        if bv_idx in dedicated_occ_bvs:
            new_bin.extend(mask_bytes)
            bv["byteOffset"] = new_off
            bv["byteLength"] = len(mask_bytes)
        else:
            new_bin.extend(bin_data[old_off : old_off + old_len])
            bv["byteOffset"] = new_off

    if needs_split_mats:
        pad = (4 - (len(new_bin) % 4)) % 4
        if pad:
            new_bin.extend(b"\x00" * pad)
        new_bv_off = len(new_bin)
        new_bin.extend(mask_bytes)

        new_bv_idx = len(buffer_views)
        buffer_views.append(
            {
                "buffer": 0,
                "byteOffset": new_bv_off,
                "byteLength": len(mask_bytes),
            }
        )

        new_img_idx = len(images)
        images.append(
            {
                "bufferView": new_bv_idx,
                "mimeType": "image/png",
                "name": mask_png_path.stem,
            }
        )

        # Inherit sampler from original occlusion texture if present
        orig_tex = textures[needs_split_mats[0]["occlusionTexture"]["index"]]
        new_tex_entry = {"source": new_img_idx}
        if "sampler" in orig_tex:
            new_tex_entry["sampler"] = orig_tex["sampler"]
        new_tex_idx = len(textures)
        textures.append(new_tex_entry)

        for mat in needs_split_mats:
            mat["occlusionTexture"]["index"] = new_tex_idx

    if gltf.get("buffers"):
        gltf["buffers"][0]["byteLength"] = len(new_bin)

    _write_glb(glb_path, gltf, bytes(new_bin))
    return True


def _probe_image_dimensions(mime_type: str, data: bytes) -> tuple[int | None, int | None]:
    # PNG IHDR
    if mime_type == "image/png" or data[:8] == b"\x89PNG\r\n\x1a\n":
        if len(data) >= 24:
            w, h = struct.unpack(">II", data[16:24])
            return int(w), int(h)
    # KTX2 header: 12-byte identifier, vkFormat(4), typeSize(4), pixelWidth(4), pixelHeight(4)
    if mime_type == "image/ktx2" or data[:12] == b"\xabKTX 20\xbb\r\n\x1a\n":
        if len(data) >= 28:
            w, h = struct.unpack("<II", data[20:28])
            return int(w), int(h)
    # JPEG SOF0/SOF2
    if mime_type == "image/jpeg" or data[:2] == b"\xff\xd8":
        i = 2
        n = len(data)
        while i + 9 < n:
            if data[i] != 0xFF:
                i += 1
                continue
            marker = data[i + 1]
            if marker in (0xC0, 0xC1, 0xC2):
                h, w = struct.unpack(">HH", data[i + 5 : i + 9])
                return int(w), int(h)
            if marker in (0xD8, 0xD9, 0x01) or (0xD0 <= marker <= 0xD7):
                i += 2
            else:
                seg_len = struct.unpack(">H", data[i + 2 : i + 4])[0]
                i += 2 + seg_len
    return None, None


def inspect_glb(glb_path: Path | str) -> dict:
    """Inspect a GLB 2.0 binary directly in Python and return mesh, UV, material, texture & extension stats."""
    path = Path(glb_path)
    gltf, bin_data = _read_glb(path)
    size_bytes = path.stat().st_size

    accessors = gltf.get("accessors", [])
    buffer_views = gltf.get("bufferViews", [])
    textures = gltf.get("textures", [])
    images = gltf.get("images", [])

    mesh_reports = []
    total_tris = 0
    has_texcoord_1 = False

    for m_idx, mesh in enumerate(gltf.get("meshes", [])):
        m_tris = 0
        m_verts = 0
        attrs_union: set[str] = set()
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            attrs_union.update(attrs.keys())
            if "TEXCOORD_1" in attrs:
                has_texcoord_1 = True
            if "POSITION" in attrs:
                m_verts += accessors[attrs["POSITION"]]["count"]
            if "indices" in prim:
                m_tris += accessors[prim["indices"]]["count"] // 3
            elif "POSITION" in attrs:
                m_tris += accessors[attrs["POSITION"]]["count"] // 3
        total_tris += m_tris
        mesh_reports.append(
            {
                "index": m_idx,
                "name": mesh.get("name", f"mesh_{m_idx}"),
                "triangles": m_tris,
                "vertices": m_verts,
                "attributes": sorted(attrs_union),
            }
        )

    mat_reports = []
    for mat in gltf.get("materials", []):
        pbr = mat.get("pbrMetallicRoughness", {})
        occ = mat.get("occlusionTexture")
        mat_reports.append(
            {
                "name": mat.get("name", "unnamed"),
                "hasBaseColor": "baseColorTexture" in pbr,
                "hasMetallicRoughness": "metallicRoughnessTexture" in pbr,
                "hasNormal": "normalTexture" in mat,
                "hasOcclusion": occ is not None,
                "occlusionTexCoord": occ.get("texCoord", 0) if isinstance(occ, dict) else None,
                "hasEmissive": "emissiveTexture" in mat or any(c > 0 for c in mat.get("emissiveFactor", [0, 0, 0])),
                "alphaMode": mat.get("alphaMode", "OPAQUE"),
            }
        )

    tex_reports = []
    for img_idx, img in enumerate(images):
        mime = img.get("mimeType", "unknown")
        bv_idx = img.get("bufferView")
        img_bytes = b""
        if bv_idx is not None and 0 <= bv_idx < len(buffer_views):
            bv = buffer_views[bv_idx]
            off = bv.get("byteOffset", 0)
            img_bytes = bin_data[off : off + bv["byteLength"]]
        w, h = _probe_image_dimensions(mime, img_bytes)
        tex_reports.append(
            {
                "index": img_idx,
                "name": img.get("name", f"image_{img_idx}"),
                "mimeType": mime,
                "width": w,
                "height": h,
                "bytes": len(img_bytes),
            }
        )

    node_names = [n.get("name", f"node_{i}") for i, n in enumerate(gltf.get("nodes", []))]

    return {
        "path": str(path),
        "size_bytes": size_bytes,
        "size_mb": round(size_bytes / (1024 * 1024), 4),
        "extensions_used": gltf.get("extensionsUsed", []),
        "extensions_required": gltf.get("extensionsRequired", []),
        "nodes": node_names,
        "meshes": mesh_reports,
        "total_triangles": total_tris,
        "has_texcoord_1": has_texcoord_1,
        "materials": mat_reports,
        "textures": tex_reports,
        "texture_count": len(textures),
    }


def _find_gltf_transform() -> list[str] | None:
    """Resolve gltf-transform invocation command, preferring direct ``node cli.js`` on Windows
    so ``cmd.exe`` batch wrappers never split comma-separated ``--slots "{a,b}"`` globs.
    """
    node_bin = shutil.which("node")
    cli_candidates = [
        REPO_ROOT / "node_modules" / "@gltf-transform" / "cli" / "bin" / "cli.js",
    ]
    appdata = os.environ.get("APPDATA", "")
    if appdata:
        cli_candidates.append(
            Path(appdata) / "npm" / "node_modules" / "@gltf-transform" / "cli" / "bin" / "cli.js"
        )
    if node_bin:
        for cli_js in cli_candidates:
            if cli_js.exists():
                return [node_bin, str(cli_js)]

    local_cmd = REPO_ROOT / "node_modules" / ".bin" / "gltf-transform.cmd"
    if local_cmd.exists():
        return [str(local_cmd)]
    local_bin = REPO_ROOT / "node_modules" / ".bin" / "gltf-transform"
    if local_bin.exists():
        return [str(local_bin)]
    found = shutil.which("gltf-transform")
    return [found] if found else None


def _find_toktx() -> str | None:
    found = shutil.which("toktx")
    if found:
        return found
    local_app = os.environ.get("LOCALAPPDATA", "")
    candidates = []
    if local_app:
        candidates.append(Path(local_app) / "KTX-Software" / "bin" / "toktx.exe")
        candidates.append(Path(local_app) / "KTX-Software" / "toktx.exe")
    candidates.extend(
        [
            Path(r"C:\Program Files\KTX-Software\bin\toktx.exe"),
            Path(r"C:\Program Files (x86)\KTX-Software\bin\toktx.exe"),
        ]
    )
    for cand in candidates:
        if cand.exists():
            return str(cand)
    return None


def _run_cli(cmd: list[str], env: dict[str, str] | None = None) -> None:
    proc = subprocess.run(cmd, capture_output=True, text=True, env=env)
    if proc.returncode != 0:
        raise RuntimeError(
            f"Command failed (exit {proc.returncode}): {' '.join(cmd)}\n"
            f"STDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
        )


def compress_glb_with_gltf_transform(raw_glb: Path, out_glb: Path) -> dict:
    """Run full production compression pipeline:
    ``dedup -> prune -> etc1s (baseColor/emissive) -> uastc --zstd 18 (normal/occlusion/MR) -> meshopt --level medium``.
    """
    gt_cmd = _find_gltf_transform()
    toktx_bin = _find_toktx()
    if not gt_cmd or not toktx_bin:
        missing = []
        if not gt_cmd:
            missing.append("gltf-transform (@gltf-transform/cli)")
        if not toktx_bin:
            missing.append("toktx (KTX-Software)")
        raise RuntimeError(
            f"Required compression tool(s) not installed: {', '.join(missing)}. "
            "Pass --skip-compress for dry validation or install after user approval."
        )

    env = os.environ.copy()
    toktx_dir = str(Path(toktx_bin).parent)
    if toktx_dir.lower() not in env.get("PATH", "").lower():
        env["PATH"] = toktx_dir + os.pathsep + env.get("PATH", "")

    TMP_COMPRESS_DIR.mkdir(parents=True, exist_ok=True)
    stem = out_glb.stem
    s1 = TMP_COMPRESS_DIR / f"{stem}_1_dedup.glb"
    s2 = TMP_COMPRESS_DIR / f"{stem}_2_prune.glb"
    s3 = TMP_COMPRESS_DIR / f"{stem}_3_etc1s.glb"
    s4 = TMP_COMPRESS_DIR / f"{stem}_4_uastc.glb"
    out_glb.parent.mkdir(parents=True, exist_ok=True)

    try:
        _run_cli(gt_cmd + ["dedup", str(raw_glb), str(s1)], env=env)
        _run_cli(gt_cmd + ["prune", str(s1), str(s2)], env=env)
        _run_cli(
            gt_cmd + ["etc1s", str(s2), str(s3), "--slots", "{baseColorTexture,emissiveTexture}"],
            env=env,
        )
        _run_cli(
            gt_cmd
            + [
                "uastc",
                str(s3),
                str(s4),
                "--slots",
                "{normalTexture,occlusionTexture,metallicRoughnessTexture}",
                "--zstd",
                "18",
            ],
            env=env,
        )
        _run_cli(gt_cmd + ["meshopt", str(s4), str(out_glb), "--level", "medium"], env=env)
    finally:
        for tmp in (s1, s2, s3, s4):
            if tmp.exists():
                try:
                    tmp.unlink()
                except OSError:
                    pass

    return {
        "compressed": True,
        "gltf_transform": " ".join(gt_cmd),
        "toktx": toktx_bin,
        "raw_bytes": raw_glb.stat().st_size,
        "compressed_bytes": out_glb.stat().st_size,
        "ratio": round(out_glb.stat().st_size / max(raw_glb.stat().st_size, 1), 4),
    }


def check_size_budgets(
    glb_path: Path,
    single_max_mb: float = SINGLE_GLB_BUDGET_MB,
    total_dir: Path | None = None,
    total_max_mb: float = TOTAL_ASSETS_BUDGET_MB,
) -> dict:
    """Enforce strict <= 25 MB single GLB and <= 150 MB total asset budgets."""
    single_bytes = glb_path.stat().st_size
    single_mb = single_bytes / (1024 * 1024)
    if single_mb > single_max_mb:
        raise RuntimeError(
            f"Single GLB budget exceeded: {glb_path.name} is {single_mb:.2f} MB > {single_max_mb:.2f} MB cap!"
        )

    total_bytes = None
    total_mb = None
    if total_dir is not None and total_dir.exists():
        total_bytes = sum(p.stat().st_size for p in total_dir.rglob("*") if p.is_file())
        total_mb = total_bytes / (1024 * 1024)
        if total_mb > total_max_mb:
            raise RuntimeError(
                f"Total asset budget exceeded in {total_dir}: {total_mb:.2f} MB > {total_max_mb:.2f} MB cap!"
            )

    return {
        "single_mb": round(single_mb, 4),
        "single_max_mb": single_max_mb,
        "total_mb": round(total_mb, 4) if total_mb is not None else None,
        "total_max_mb": total_max_mb,
        "passed": True,
    }


def export_glb(
    objects: Iterable[bpy.types.Object],
    out_glb: Path | str,
    compress: bool = True,
    mask_png_path: Path | str | None = None,
    single_max_mb: float = SINGLE_GLB_BUDGET_MB,
    total_dir_for_budget: Path | None = None,
    total_max_mb: float = TOTAL_ASSETS_BUDGET_MB,
) -> dict:
    """Export selected ``objects`` to GLB 2.0 (preserving ``TEXCOORD_0`` & ``TEXCOORD_1``),
    optionally compress with ``gltf-transform``, enforce size budgets, and inspect binary output.
    """
    obj_list = [o for o in objects if o is not None]
    if not obj_list:
        raise ValueError("export_glb() received no objects to export.")

    out_path = Path(out_glb)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    # Select ONLY target objects
    bpy.ops.object.select_all(action="DESELECT")
    prev_hide = {}
    for o in obj_list:
        prev_hide[o] = (o.hide_viewport, o.hide_render)
        o.hide_viewport = False
        o.hide_render = False
        o.select_set(True)
    bpy.context.view_layer.objects.active = obj_list[0]

    raw_path = (TMP_COMPRESS_DIR / f"{out_path.stem}_raw.glb") if compress else out_path
    raw_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        bpy.ops.export_scene.gltf(
            filepath=str(raw_path),
            export_format="GLB",
            use_selection=True,
            export_yup=True,
            export_apply=True,
            export_texcoords=True,
            export_normals=True,
            export_tangents=True,
            export_materials="EXPORT",
            export_attributes=True,
            export_image_format="AUTO",
        )
    finally:
        for o, (hv, hr) in prev_hide.items():
            o.hide_viewport = hv
            o.hide_render = hr

    mask_patched = False
    if mask_png_path is not None:
        mask_patched = patch_glb_occlusion_mask(raw_path, Path(mask_png_path))

    compression_info = {"compressed": False}
    if compress:
        try:
            compression_info = compress_glb_with_gltf_transform(raw_path, out_path)
        finally:
            if raw_path.exists():
                try:
                    raw_path.unlink()
                except OSError:
                    pass

    budget_info = check_size_budgets(
        out_path,
        single_max_mb=single_max_mb,
        total_dir=total_dir_for_budget,
        total_max_mb=total_max_mb,
    )
    inspection = inspect_glb(out_path)
    inspection["mask_rgb_preserved"] = mask_patched
    inspection["compression"] = compression_info
    inspection["budget"] = budget_info
    return inspection
