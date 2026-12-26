"""Poly Haven 1K CC0 PBR texture fetcher, local cache, Principled BSDF builder, and CREDITS.md logger."""

from __future__ import annotations

import datetime
import json
import math
import urllib.request
from pathlib import Path
from typing import Iterable

import bpy
import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[2]
CACHE_ROOT = REPO_ROOT / "blender" / "work" / "cache"
CREDITS_PATH = REPO_ROOT / "assets" / "CREDITS.md"
USER_AGENT = "ParisNotreDameBlenderPipeline/1.0"


def _http_get_json(url: str, timeout: float = 30.0) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _http_download(url: str, dest: Path, timeout: float = 60.0) -> int:
    dest.parent.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = resp.read()
    dest.write_bytes(data)
    return len(data)


def _pick_format_entry(res_dict: dict, preferred_exts: tuple[str, ...] = ("png", "jpg")) -> tuple[str, dict] | None:
    if not isinstance(res_dict, dict):
        return None
    for ext in preferred_exts:
        if ext in res_dict and isinstance(res_dict[ext], dict) and "url" in res_dict[ext]:
            return ext, res_dict[ext]
    for ext, val in res_dict.items():
        if isinstance(val, dict) and "url" in val:
            return ext, val
    return None


def _srgb_to_linear_scalar(c: float) -> float:
    c = max(0.0, min(1.0, c))
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_to_linear_rgb(hex_color: str) -> tuple[float, float, float]:
    h = hex_color.strip().lstrip("#")
    if len(h) != 6:
        raise ValueError(f"Expected 6-digit hex color, got {hex_color!r}")
    r = int(h[0:2], 16) / 255.0
    g = int(h[2:4], 16) / 255.0
    b = int(h[4:6], 16) / 255.0
    return (_srgb_to_linear_scalar(r), _srgb_to_linear_scalar(g), _srgb_to_linear_scalar(b))


def hex_to_srgb_rgb(hex_color: str) -> tuple[float, float, float]:
    h = hex_color.strip().lstrip("#")
    if len(h) != 6:
        raise ValueError(f"Expected 6-digit hex color, got {hex_color!r}")
    return (int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0)


def update_credits_md(
    asset_id: str,
    display_name: str,
    authors: list[str],
    resolution: str,
    maps_downloaded: list[str],
    total_bytes: int,
    credits_path: Path = CREDITS_PATH,
) -> None:
    """Idempotently record a downloaded Poly Haven CC0 PBR texture in ``assets/CREDITS.md``."""
    if not credits_path.exists():
        return

    text = credits_path.read_text(encoding="utf-8")
    url = f"https://polyhaven.com/a/{asset_id}"
    today = datetime.date.today().isoformat()
    author_str = ", ".join(authors) if authors else "Poly Haven"
    size_mb = total_bytes / (1024 * 1024)
    maps_label = "+".join(maps_downloaded)
    new_row = (
        f"| {display_name} (`{asset_id}`, {author_str}) | {url} | CC0 | "
        f"{resolution.upper()} PBR ({maps_label}, {size_mb:.2f} MB cache) | "
        f"`blender/work/cache/{asset_id}/` (embedded in GLB) | {today} |"
    )

    lines = text.splitlines()
    # Replace existing row for this Poly Haven URL if already present
    for idx, line in enumerate(lines):
        if url in line and line.strip().startswith("|"):
            lines[idx] = new_row
            credits_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            return

    # Remove the placeholder "_None standalone yet..." row under ## PBR Textures if present
    cleaned: list[str] = []
    for line in lines:
        if "_None standalone yet" in line:
            continue
        cleaned.append(line)

    # Locate the PBR Textures table separator line and append the new row at end of table
    pbr_header_idx = None
    for idx, line in enumerate(cleaned):
        if line.strip().startswith("## PBR Textures"):
            pbr_header_idx = idx
            break

    if pbr_header_idx is None:
        cleaned.append("")
        cleaned.append("## PBR Textures (`assets/textures/`)")
        cleaned.append("")
        cleaned.append("| Asset Name | Poly Haven URL | License | Resolution | Local Path | Date |")
        cleaned.append("| :--- | :--- | :--- | :--- | :--- | :--- |")
        cleaned.append(new_row)
    else:
        insert_idx = pbr_header_idx + 1
        in_table = False
        while insert_idx < len(cleaned):
            stripped = cleaned[insert_idx].strip()
            if stripped.startswith("|"):
                in_table = True
                insert_idx += 1
            elif in_table:
                break
            else:
                insert_idx += 1
        cleaned.insert(insert_idx, new_row)

    credits_path.write_text("\n".join(cleaned) + "\n", encoding="utf-8")


def fetch_polyhaven_pbr(
    asset_id: str,
    resolution: str = "1k",
    cache_root: Path = CACHE_ROOT,
    update_credits: bool = True,
) -> dict:
    """Download (or reuse cached) 1K CC0 PBR maps for ``asset_id`` from Poly Haven.

    Returns dict with keys: ``asset_id``, ``name``, ``authors``, ``url``,
    ``resolution``, ``cache_dir``, ``maps`` (dict of canonical keys:
    ``diffuse``, ``nor_gl``, ``rough``, ``metal``, ``ao``, ``arm`` -> ``Path``),
    ``from_cache``.
    """
    cache_dir = Path(cache_root) / asset_id
    cache_dir.mkdir(parents=True, exist_ok=True)
    meta_path = cache_dir / "metadata.json"

    if meta_path.exists():
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        cached_maps = {k: Path(v) for k, v in meta.get("maps", {}).items()}
        if cached_maps.get("diffuse") and cached_maps["diffuse"].exists() and cached_maps.get("nor_gl") and cached_maps["nor_gl"].exists():
            if update_credits:
                total_bytes = sum(p.stat().st_size for p in cached_maps.values() if p.exists())
                update_credits_md(
                    asset_id=asset_id,
                    display_name=meta.get("name", asset_id),
                    authors=meta.get("authors", []),
                    resolution=resolution,
                    maps_downloaded=list(cached_maps.keys()),
                    total_bytes=total_bytes,
                )
            meta["maps"] = cached_maps
            meta["cache_dir"] = cache_dir
            meta["from_cache"] = True
            return meta

    info = _http_get_json(f"https://api.polyhaven.com/info/{asset_id}")
    files = _http_get_json(f"https://api.polyhaven.com/files/{asset_id}")

    display_name = info.get("name", asset_id)
    authors_raw = info.get("authors", {})
    authors = list(authors_raw.keys()) if isinstance(authors_raw, dict) else list(authors_raw or [])

    # Canonical map keys -> Poly Haven file API keys
    wanted = [
        ("diffuse", ("Diffuse", "diff", "albedo", "col")),
        ("nor_gl", ("nor_gl",)),
        ("rough", ("Rough", "rough")),
        ("metal", ("Metal", "metal")),
        ("ao", ("AO", "ao")),
        ("arm", ("arm",)),
    ]

    downloaded_maps: dict[str, Path] = {}
    total_bytes = 0

    for canon_key, api_keys in wanted:
        # Skip arm if we already got rough
        if canon_key == "arm" and "rough" in downloaded_maps:
            continue
        found_entry = None
        for ak in api_keys:
            if ak in files and isinstance(files[ak], dict):
                res_dict = files[ak].get(resolution) or files[ak].get("1k")
                found_entry = _pick_format_entry(res_dict, preferred_exts=("png", "jpg"))
                if found_entry is not None:
                    break
        if found_entry is None:
            continue
        ext, file_info = found_entry
        dest = cache_dir / f"{asset_id}_{canon_key}_{resolution}.{ext}"
        if not dest.exists():
            total_bytes += _http_download(file_info["url"], dest)
        else:
            total_bytes += dest.stat().st_size
        downloaded_maps[canon_key] = dest

    if "diffuse" not in downloaded_maps or "nor_gl" not in downloaded_maps:
        raise RuntimeError(
            f"Poly Haven asset {asset_id!r} missing required 1K maps (got {list(downloaded_maps.keys())})"
        )

    meta_save = {
        "asset_id": asset_id,
        "name": display_name,
        "authors": authors,
        "url": f"https://polyhaven.com/a/{asset_id}",
        "license": "CC0",
        "resolution": resolution,
        "dimensions_mm": info.get("dimensions"),
        "maps": {k: str(v) for k, v in downloaded_maps.items()},
    }
    meta_path.write_text(json.dumps(meta_save, indent=2), encoding="utf-8")

    if update_credits:
        update_credits_md(
            asset_id=asset_id,
            display_name=display_name,
            authors=authors,
            resolution=resolution,
            maps_downloaded=list(downloaded_maps.keys()),
            total_bytes=total_bytes,
        )

    meta_save["maps"] = downloaded_maps
    meta_save["cache_dir"] = cache_dir
    meta_save["from_cache"] = False
    return meta_save


def _load_blender_image(path: Path, colorspace: str = "sRGB", pack: bool = True) -> bpy.types.Image:
    img = bpy.data.images.load(str(path), check_existing=True)
    try:
        img.colorspace_settings.name = colorspace
    except Exception:
        pass
    if pack:
        try:
            img.pack()
        except Exception:
            pass
    return img


def generate_tinted_albedo_variant(
    source_diffuse_path: Path,
    out_path: Path,
    target_hex: str,
    contrast: float = 0.65,
    highlight_hex: str | None = None,
) -> Path:
    """Create a glTF-ready tinted 1K PNG preserving Poly Haven surface grain & wear.

    Normalizes the source albedo's luminance variation around 1.0 and maps it
    onto ``target_hex`` (with optional subtle metallic/patina micro-variation
    toward ``highlight_hex`` on bright worn micro-scratches). Cached on disk.
    """
    if out_path.exists():
        return out_path

    src = bpy.data.images.load(str(source_diffuse_path), check_existing=False)
    try:
        w, h = src.size[0], src.size[1]
        buf = np.empty(w * h * 4, dtype=np.float32)
        src.pixels.foreach_get(buf)
        rgba = buf.reshape((h, w, 4))

        # Perceptual luminance in [0..1]
        lum = 0.2126 * rgba[:, :, 0] + 0.7152 * rgba[:, :, 1] + 0.0722 * rgba[:, :, 2]
        mean_lum = float(np.mean(lum))
        std_lum = float(np.std(lum)) + 1e-5
        # Centered micro-variation z-score clamped cleanly
        z = np.clip((lum - mean_lum) / std_lum, -2.2, 2.5)
        # Variation multiplier around 1.0
        var = np.clip(1.0 + z * (0.24 * contrast), 0.55, 1.55)

        tr, tg, tb = hex_to_srgb_rgb(target_hex)
        out_rgb = np.empty((h, w, 3), dtype=np.float32)
        out_rgb[:, :, 0] = tr * var
        out_rgb[:, :, 1] = tg * var
        out_rgb[:, :, 2] = tb * var

        if highlight_hex is not None:
            hr, hg, hb = hex_to_srgb_rgb(highlight_hex)
            # Subtle bright scratch highlights only in upper tail of z
            wear_mask = np.clip((z - 0.85) / 1.4, 0.0, 1.0) * 0.35
            out_rgb[:, :, 0] = out_rgb[:, :, 0] * (1.0 - wear_mask) + hr * wear_mask
            out_rgb[:, :, 1] = out_rgb[:, :, 1] * (1.0 - wear_mask) + hg * wear_mask
            out_rgb[:, :, 2] = out_rgb[:, :, 2] * (1.0 - wear_mask) + hb * wear_mask

        out_rgba = np.ones((h, w, 4), dtype=np.float32)
        out_rgba[:, :, :3] = np.clip(out_rgb, 0.0, 1.0)

        out_img = bpy.data.images.new(out_path.stem, width=w, height=h, alpha=False, float_buffer=False)
        out_img.colorspace_settings.name = "Non-Color"  # Write exact sRGB byte values without double-transform
        out_img.pixels.foreach_set(out_rgba.ravel())
        out_img.filepath_raw = str(out_path)
        out_img.file_format = "PNG"
        out_img.save()
        bpy.data.images.remove(out_img)
    finally:
        bpy.data.images.remove(src)

    return out_path


def generate_remapped_roughness_variant(
    source_rough_path: Path,
    out_path: Path,
    rough_min: float = 0.32,
    rough_max: float = 0.62,
) -> Path:
    """Remap a Poly Haven roughness texture cleanly into ``[rough_min, rough_max]``
    so glTF 2.0 exports direct 1:1 PBR roughness without unsupported math nodes.
    """
    if out_path.exists():
        return out_path

    src = bpy.data.images.load(str(source_rough_path), check_existing=False)
    try:
        w, h = src.size[0], src.size[1]
        buf = np.empty(w * h * 4, dtype=np.float32)
        src.pixels.foreach_get(buf)
        rgba = buf.reshape((h, w, 4))
        ch = rgba[:, :, 0]
        lo = float(np.percentile(ch, 5))
        hi = float(np.percentile(ch, 95))
        span = max(hi - lo, 1e-4)
        norm = np.clip((ch - lo) / span, 0.0, 1.0)
        remapped = np.clip(rough_min + norm * (rough_max - rough_min), 0.04, 0.98)

        out_rgba = np.ones((h, w, 4), dtype=np.float32)
        out_rgba[:, :, 0] = remapped
        out_rgba[:, :, 1] = remapped
        out_rgba[:, :, 2] = remapped

        out_img = bpy.data.images.new(out_path.stem, width=w, height=h, alpha=False, float_buffer=False)
        out_img.colorspace_settings.name = "Non-Color"
        out_img.pixels.foreach_set(out_rgba.ravel())
        out_img.filepath_raw = str(out_path)
        out_img.file_format = "PNG"
        out_img.save()
        bpy.data.images.remove(out_img)
    finally:
        bpy.data.images.remove(src)

    return out_path


def build_polyhaven_material(
    asset_id: str,
    material_name: str,
    resolution: str = "1k",
    uv_map_name: str = "UVMap",
    uv_scale: tuple[float, float] = (1.0, 1.0),
    use_triplanar: bool = False,
    tint_hex: str | None = None,
    highlight_hex: str | None = None,
    tint_tag: str | None = None,
    metallic: float = 0.0,
    roughness_range: tuple[float, float] | None = None,
    normal_strength: float = 0.85,
    coat_weight: float = 0.0,
    coat_roughness: float = 0.25,
    update_credits: bool = True,
) -> tuple[bpy.types.Material, dict]:
    """Fetch 1K CC0 PBR maps from Poly Haven and construct a glTF-exportable Principled BSDF material."""
    meta = fetch_polyhaven_pbr(asset_id, resolution=resolution, update_credits=update_credits)
    maps = meta["maps"]
    cache_dir = Path(meta["cache_dir"])

    diffuse_path = maps["diffuse"]
    if tint_hex is not None:
        tag = tint_tag or tint_hex.lstrip("#").lower()
        tinted_path = cache_dir / f"{asset_id}_diffuse_{tag}_{resolution}.png"
        diffuse_path = generate_tinted_albedo_variant(
            diffuse_path, tinted_path, target_hex=tint_hex, highlight_hex=highlight_hex
        )

    rough_path = maps.get("rough")
    if rough_path is not None and roughness_range is not None:
        rmin, rmax = roughness_range
        remapped_path = cache_dir / f"{asset_id}_rough_{int(rmin*100)}_{int(rmax*100)}_{resolution}.png"
        rough_path = generate_remapped_roughness_variant(rough_path, remapped_path, rmin, rmax)

    mat = bpy.data.materials.new(name=material_name)
    if getattr(mat, "node_tree", None) is None:
        mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out_node = nt.nodes.new("ShaderNodeOutputMaterial")
    out_node.location = (600, 0)

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    bsdf.inputs["Metallic"].default_value = float(metallic)
    if "Coat Weight" in bsdf.inputs and coat_weight > 0.0:
        bsdf.inputs["Coat Weight"].default_value = float(coat_weight)
        bsdf.inputs["Coat Roughness"].default_value = float(coat_roughness)
    nt.links.new(bsdf.outputs["BSDF"], out_node.inputs["Surface"])

    # UV / Triplanar vector setup
    mapping = nt.nodes.new("ShaderNodeMapping")
    mapping.location = (-680, 0)
    mapping.inputs["Scale"].default_value = (float(uv_scale[0]), float(uv_scale[1]), 1.0)

    if use_triplanar:
        tex_coord = nt.nodes.new("ShaderNodeTexCoord")
        tex_coord.location = (-900, 0)
        nt.links.new(tex_coord.outputs["Object"], mapping.inputs["Vector"])
    else:
        uv_node = nt.nodes.new("ShaderNodeUVMap")
        uv_node.uv_map = uv_map_name
        uv_node.location = (-900, 0)
        nt.links.new(uv_node.outputs["UV"], mapping.inputs["Vector"])

    def _make_tex_node(img_path: Path, colorspace: str, loc: tuple[int, int]) -> bpy.types.ShaderNodeTexImage:
        node = nt.nodes.new("ShaderNodeTexImage")
        node.location = loc
        node.image = _load_blender_image(img_path, colorspace=colorspace, pack=True)
        if use_triplanar:
            node.projection = "BOX"
            node.projection_blend = 0.2
        nt.links.new(mapping.outputs["Vector"], node.inputs["Vector"])
        return node

    # Base Color
    tex_diff = _make_tex_node(diffuse_path, "sRGB", (-360, 260))
    nt.links.new(tex_diff.outputs["Color"], bsdf.inputs["Base Color"])

    # Roughness (or ARM G-channel fallback)
    if rough_path is not None:
        tex_rough = _make_tex_node(rough_path, "Non-Color", (-360, -20))
        nt.links.new(tex_rough.outputs["Color"], bsdf.inputs["Roughness"])
    elif "arm" in maps:
        tex_arm = _make_tex_node(maps["arm"], "Non-Color", (-360, -20))
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        sep.location = (-60, -20)
        nt.links.new(tex_arm.outputs["Color"], sep.inputs["Color"])
        nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])

    # Normal Map (OpenGL nor_gl -> matches Blender & Three.js/glTF)
    tex_nor = _make_tex_node(maps["nor_gl"], "Non-Color", (-360, -320))
    norm_node = nt.nodes.new("ShaderNodeNormalMap")
    norm_node.location = (-60, -320)
    norm_node.space = "TANGENT"
    norm_node.uv_map = uv_map_name
    norm_node.inputs["Strength"].default_value = float(normal_strength)
    nt.links.new(tex_nor.outputs["Color"], norm_node.inputs["Color"])
    nt.links.new(norm_node.outputs["Normal"], bsdf.inputs["Normal"])

    return mat, meta
