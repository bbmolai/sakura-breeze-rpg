"""Master headless Blender build orchestrator for the Paris / Notre-Dame PBR asset pipeline.

Supports Phase 3 (build_v1) and Phase 4 (build_v2) full production builds:
    E:\blender\blender.exe -b -P blender/build_all.py -- --version 2 --only all
    E:\blender\blender.exe -b -P blender/build_all.py -- --version 2 --only skyline
    E:\blender\blender.exe -b -P blender/build_all.py -- --version 2 --only quays
    E:\blender\blender.exe -b -P blender/build_all.py -- --version 2 --only props
    E:\blender\blender.exe -b -P blender/build_all.py -- --version 2 --only plaza
"""

from __future__ import annotations

import argparse
import datetime
import json
import sys
import time
from pathlib import Path

import bpy

REPO_ROOT = Path(__file__).resolve().parents[1]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from blender.builders.bridge import build_seine_bridge
from blender.builders.fracture import build_cathedral_fragments
from blender.builders.haussmann import build_haussmann_district
from blender.builders.notre_dame import build_notre_dame_cathedral
from blender.builders.parisian_lamp import build_parisian_lamp
from blender.builders.quays import build_seine_quays
from blender.builders.street_props import build_street_props
from blender.lib.export import SINGLE_GLB_BUDGET_MB, TOTAL_ASSETS_BUDGET_MB, export_glb
from blender.lib.scene_setup import reset_scene
from blender.tests.test_coords import run_coord_test

MANIFEST_PATH = REPO_ROOT / "assets" / "models" / "manifest.json"
WORLD_LAYOUT_PATH = REPO_ROOT / "blender" / "data" / "world_layout.json"
ASSETS_DIR = REPO_ROOT / "assets"


def _parse_cli_args(argv: list[str]) -> argparse.Namespace:
    if "--" in argv:
        user_args = argv[argv.index("--") + 1 :]
    else:
        user_args = []

    parser = argparse.ArgumentParser(description="Paris / Notre-Dame Blender 5.3.1 PBR Asset Build Pipeline")
    parser.add_argument("--version", type=int, default=2, help="Build version number N -> build_vN")
    parser.add_argument(
        "--only",
        type=str,
        default="all",
        help="Area filter: plaza | cathedral | quays | skyline | props | all (comma-separated allowed)",
    )
    parser.add_argument(
        "--skip-compress",
        action="store_true",
        help="Skip gltf-transform Meshopt+KTX2 compression (raw GLB dry validation)",
    )
    parser.add_argument(
        "--out-dir",
        "--dry-run-dir",
        dest="out_dir",
        type=str,
        default=None,
        help="Custom/dry-run output directory (does NOT modify assets/models/manifest.json)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Allow overwriting an existing assets/models/build_vN directory",
    )
    parser.add_argument(
        "--bake-res",
        type=int,
        default=None,
        help="Optional power-of-two override for Cycles bake resolution",
    )
    parser.add_argument(
        "--skip-preview",
        action="store_true",
        help="Skip Cycles preview rendering",
    )
    parser.add_argument(
        "--skip-impostor",
        action="store_true",
        help="Skip orthographic billboard impostor rendering (plaza lamp)",
    )
    return parser.parse_args(user_args)


def _json_safe_path(val) -> str | None:
    if val is None:
        return None
    return str(val)


def _build_manifest_entry(item: dict, manifest_url: str) -> dict:
    meta = dict(item.get("manifest_meta") or {})
    entry: dict = {
        "id": item["id"],
        "name": meta.get("name", item["id"]),
        "mapId": meta.get("mapId", "notre_dame"),
        "url": manifest_url,
        "position": meta.get("position", [0, 0, 0]),
        "rotation": meta.get("rotation", [0, 0, 0]),
        "scale": meta.get("scale", 1),
        "alignToGround": meta.get("alignToGround", False),
        "centerXZ": meta.get("centerXZ", False),
        "castShadow": meta.get("castShadow", True),
        "receiveShadow": meta.get("receiveShadow", True),
        "envMapIntensity": meta.get("envMapIntensity", 1.0),
        "replacesProceduralIds": list(meta.get("replacesProceduralIds", [])),
    }
    if "billboard" in meta:
        entry["billboard"] = bool(meta["billboard"])
    if meta.get("lazy"):
        entry["lazy"] = True
    if meta.get("cathedralDestructible"):
        entry["cathedralDestructible"] = True
    if meta.get("cathedralFragments"):
        entry["cathedralFragments"] = True
    if meta.get("lodDistances"):
        entry["lodDistances"] = list(meta["lodDistances"])
    if meta.get("source"):
        entry["source"] = meta["source"]
    if meta.get("license"):
        entry["license"] = meta["license"]
    return entry


def _export_and_record(
    item: dict,
    out_root: Path,
    build_id: str,
    compress: bool,
    is_dry_run: bool,
    manifest_entries_override: list[dict] | None = None,
) -> dict:
    zone = item["zone"]
    asset_id = item["id"]
    glb_rel = Path(zone) / f"{asset_id}.glb"
    glb_out = out_root / glb_rel
    budget_dir = ASSETS_DIR if not is_dry_run else out_root

    mask_path = item.get("mask_path")
    export_info = export_glb(
        objects=item["objects"],
        out_glb=glb_out,
        compress=compress,
        mask_png_path=mask_path,
        single_max_mb=SINGLE_GLB_BUDGET_MB,
        total_dir_for_budget=budget_dir,
        total_max_mb=TOTAL_ASSETS_BUDGET_MB,
    )

    # Verify TEXCOORD_1 survived whenever the asset carries a UV1 baked occlusion/weathering mask
    if mask_path is not None and not export_info["has_texcoord_1"]:
        raise RuntimeError(f"Exported GLB {glb_out} is missing TEXCOORD_1 (UVMap_AO)!")

    manifest_url = f"./assets/models/{build_id}/{glb_rel.as_posix()}"
    if manifest_entries_override is not None:
        manifest_entries = manifest_entries_override
    else:
        manifest_entries = [_build_manifest_entry(item, manifest_url)]

    lods_data = item.get("lods") or {}
    triangles = lods_data.get("triangles") or {"LOD0": export_info["total_triangles"]}
    ratios_actual = lods_data.get("ratios_actual") or {}

    record = {
        "id": asset_id,
        "zone": zone,
        "glbPath": str(glb_out),
        "url": manifest_url,
        "sizeBytes": export_info["size_bytes"],
        "sizeMB": export_info["size_mb"],
        "triangles": triangles,
        "lodRatiosActual": ratios_actual,
        "hasTexcoord1": export_info["has_texcoord_1"],
        "maskRgbPreserved": export_info["mask_rgb_preserved"],
        "extensionsUsed": export_info["extensions_used"],
        "extensionsRequired": export_info["extensions_required"],
        "materials": export_info["materials"],
        "textures": export_info["textures"],
        "polyhaven": item.get("polyhaven"),
        "bake": item.get("bake"),
        "impostor": (
            {k: v for k, v in item["impostor"].items() if k != "card_object"}
            if isinstance(item.get("impostor"), dict)
            else item.get("impostor")
        ),
        "colliders": item.get("colliders") or [
            n for n in export_info.get("nodes", []) if isinstance(n, str) and n.startswith("COL_")
        ],
        "worldBounds": item.get("world_bounds"),
        "layoutContract": item.get("layout_contract"),
        "previewPng": _json_safe_path(item.get("preview_png")),
        "blendPath": _json_safe_path(item.get("blend_path")),
        "replacesProceduralIds": sorted(
            {
                pid
                for me in manifest_entries
                for pid in (me.get("replacesProceduralIds") or [])
            }
        ),
        "instancedManifestIds": [me["id"] for me in manifest_entries],
        "compression": export_info["compression"],
        "manifestEntries": manifest_entries,
    }
    return record


def _load_all_lamps_from_layout() -> list[dict]:
    if not WORLD_LAYOUT_PATH.exists():
        raise FileNotFoundError(f"Missing {WORLD_LAYOUT_PATH}")
    data = json.loads(WORLD_LAYOUT_PATH.read_text(encoding="utf-8"))
    lamps = data.get("lamps", [])
    if not lamps:
        raise RuntimeError(f"No lamps found in {WORLD_LAYOUT_PATH}")
    return lamps


def _update_manifest_non_destructive(
    build_id: str,
    built_assets: list[dict],
    compressed: bool,
    inherit_from_active: bool = True,
) -> dict:
    """Safely add/update ``builds[build_id]`` in ``assets/models/manifest.json`` preserving ALL previous builds.

    When running an incremental zone build (e.g., ``--version 3 --only cathedral``), inherits
    unchanged zone entries from the previous ``activeBuild`` so the game keeps all perimeter
    assets without duplicating GLB files on disk!
    """
    if MANIFEST_PATH.exists():
        manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    else:
        manifest = {
            "schemaVersion": 1,
            "activeBuild": build_id,
            "unit": "meter",
            "upAxis": "+Y",
            "referenceCharacterHeightMeters": 1.65,
            "budgets": {"totalAssetsMaxMB": 150, "singleGlbMaxMB": 25},
            "builds": {},
        }

    zones: dict[str, list[dict]] = {
        "cathedral": [],
        "plaza": [],
        "quays": [],
        "skyline": [],
        "props": [],
    }

    prev_active = manifest.get("activeBuild")
    if inherit_from_active:
        # First inherit any existing unchanged zones already in build_id (or prev_active),
        # and for any still-empty zone fall back to the most recent prior build with entries.
        builds_map = manifest.get("builds", {})
        candidate_ids = []
        if prev_active and prev_active in builds_map:
            candidate_ids.append(prev_active)
        if build_id in builds_map and build_id not in candidate_ids:
            candidate_ids.append(build_id)
        for bid in reversed(list(builds_map.keys())):
            if bid not in candidate_ids and bid != "build_v0_test":
                candidate_ids.append(bid)
        for zname in list(zones.keys()):
            for cid in candidate_ids:
                entries = builds_map.get(cid, {}).get("zones", {}).get(zname, [])
                if entries:
                    zones[zname] = json.loads(json.dumps(entries))
                    break

    built_zones = {item["zone"] for item in built_assets}
    for bz in built_zones:
        zones[bz] = []

    for item in built_assets:
        zone = item["zone"]
        for entry in item["manifestEntries"]:
            zones.setdefault(zone, []).append(entry)

    # Preserve build_v0_test verification metadata reference cleanly
    v0_verif = manifest.get("builds", {}).get("build_v0_test", {}).get("verification")

    build_entry = {
        "createdAt": datetime.date.today().isoformat(),
        "description": (
            f"Blender 5.3.1 Cycles GPU PBR build ({build_id}, "
            f"{'Meshopt+KTX2 compressed' if compressed else 'uncompressed raw GLB'}): "
            "Full 252-piece destructible Notre-Dame de Paris Gothic cathedral + on-demand "
            "Cell Fracture shard pack, combined with Paris Île de la Cité surroundings."
        ),
        "zones": zones,
    }
    if v0_verif:
        build_entry["verification"] = v0_verif

    manifest.setdefault("builds", {})[build_id] = build_entry
    manifest["activeBuild"] = build_id
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return manifest


def _print_asset_summary(a: dict) -> None:
    tris = a.get("triangles") or {}
    t0 = tris.get("LOD0", "-")
    t1 = tris.get("LOD1", "-")
    t2 = tris.get("LOD2", "-")
    bake = a.get("bake") or {}
    bake_str = (
        f"{bake.get('bake_seconds')}s @ {bake.get('resolution')}px ({bake.get('gpu_backend')})"
        if bake
        else "n/a"
    )
    inst_cnt = len(a.get("instancedManifestIds") or [])
    col_cnt = len(a.get("colliders") or [])
    print(
        f"[build_all] ASSET {a['zone']}/{a['id']}: {a['sizeMB']:.3f} MB | "
        f"LOD0/1/2={t0}/{t1}/{t2} tris | UV1={a['hasTexcoord1']} | maskRGB={a['maskRgbPreserved']} | "
        f"COL={col_cnt} | instances={inst_cnt} | bake={bake_str}"
    )


def main() -> None:
    t_start = time.perf_counter()
    args = _parse_cli_args(sys.argv)
    build_id = f"build_v{args.version}"
    is_dry_run = args.out_dir is not None

    if is_dry_run:
        out_root = Path(args.out_dir)
        if not out_root.is_absolute():
            out_root = (REPO_ROOT / out_root).resolve()
    else:
        out_root = REPO_ROOT / "assets" / "models" / build_id
        if out_root.exists() and not args.force:
            raise RuntimeError(
                f"Refusing to overwrite existing build directory {out_root} (non-destructive rule). "
                "Increment --version N or pass --force explicitly."
            )

    out_root.mkdir(parents=True, exist_ok=True)
    compress = not args.skip_compress

    print(
        f"[build_all] Starting {build_id} | area={args.only} | compress={compress} | "
        f"dry_run={is_dry_run} | out={out_root}"
    )

    # 1. Run end-to-end coordinate roundtrip self-test first
    coord_result = run_coord_test()

    # 2. Initial headless scene reset + Cycles OPTIX GPU init
    scene_info = reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
    print(f"[build_all] Scene ready: {json.dumps(scene_info)}")

    areas = (
        ["cathedral", "plaza", "quays", "skyline", "props"]
        if args.only.lower() == "all"
        else [a.strip().lower() for a in args.only.split(",") if a.strip()]
    )

    built_assets: list[dict] = []

    # ------------------------------------------------------------------
    # ZONE: CATHEDRAL (252 ND_<id> Gothic PBR Cathedral + On-Demand Cell Fracture Shards)
    # ------------------------------------------------------------------
    if "cathedral" in areas:
        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        nd_build = build_notre_dame_cathedral(
            bake_resolution=args.bake_res,
            render_preview=not args.skip_preview,
            save_blend=True,
        )
        rec_nd = _export_and_record(
            item=nd_build,
            out_root=out_root,
            build_id=build_id,
            compress=compress,
            is_dry_run=is_dry_run,
        )
        built_assets.append(rec_nd)
        _print_asset_summary(rec_nd)

        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        frac_build = build_cathedral_fragments(
            render_preview=not args.skip_preview,
            save_blend=True,
        )
        rec_fr = _export_and_record(
            item=frac_build,
            out_root=out_root,
            build_id=build_id,
            compress=compress,
            is_dry_run=is_dry_run,
        )
        built_assets.append(rec_fr)
        _print_asset_summary(rec_fr)

    # ------------------------------------------------------------------
    # ZONE: PLAZA (1 hero Candélabre de Paris GLB -> 10 URL-cached instances!)
    # ------------------------------------------------------------------
    if "plaza" in areas:
        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        lamp_build = build_parisian_lamp(
            lamp_id="plaza_lamp_01",
            polyhaven_asset_id="metal_plate_02",
            bake_resolution=args.bake_res,
            render_preview=not args.skip_preview,
            render_impostor=not args.skip_impostor,
            save_blend=True,
        )
        lamp_build["zone"] = "plaza"

        glb_url = f"./assets/models/{build_id}/plaza/{lamp_build['id']}.glb"
        all_lamps = _load_all_lamps_from_layout()
        lamp_manifest_entries: list[dict] = []
        for lspec in all_lamps:
            lid = lspec["id"]
            lamp_manifest_entries.append(
                {
                    "id": lid,
                    "name": f"Parisian Haussmann Cast-Iron Streetlamp ({lid})",
                    "mapId": "notre_dame",
                    "url": glb_url,
                    "position": lspec["position"],
                    "rotation": [0, lspec.get("rotationY", 0), 0],
                    "scale": 1,
                    "alignToGround": False,
                    "centerXZ": False,
                    "castShadow": True,
                    "receiveShadow": True,
                    "envMapIntensity": 1.0,
                    "replacesProceduralIds": [lid],
                    "lodDistances": [24, 52, 95],
                    "source": lamp_build["polyhaven"]["url"],
                    "license": "CC0",
                }
            )

        rec = _export_and_record(
            item=lamp_build,
            out_root=out_root,
            build_id=build_id,
            compress=compress,
            is_dry_run=is_dry_run,
            manifest_entries_override=lamp_manifest_entries,
        )
        built_assets.append(rec)
        _print_asset_summary(rec)

    # ------------------------------------------------------------------
    # ZONE: QUAYS (Two-Tier Walkable Seine Quays + 3-Arch Pont Stone Bridge)
    # ------------------------------------------------------------------
    if "quays" in areas:
        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        quays_build = build_seine_quays(
            bake_resolution=args.bake_res,
            render_preview=not args.skip_preview,
            save_blend=True,
        )
        rec_q = _export_and_record(
            item=quays_build,
            out_root=out_root,
            build_id=build_id,
            compress=compress,
            is_dry_run=is_dry_run,
        )
        built_assets.append(rec_q)
        _print_asset_summary(rec_q)

        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        bridge_build = build_seine_bridge(
            bake_resolution=args.bake_res,
            render_preview=not args.skip_preview,
            save_blend=True,
        )
        rec_b = _export_and_record(
            item=bridge_build,
            out_root=out_root,
            build_id=build_id,
            compress=compress,
            is_dry_run=is_dry_run,
        )
        built_assets.append(rec_b)
        _print_asset_summary(rec_b)

    # ------------------------------------------------------------------
    # ZONE: PROPS (Parisian Bouquinistes Bookstalls + Cast-Iron/Wood Benches)
    # ------------------------------------------------------------------
    if "props" in areas:
        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        prop_builds = build_street_props(
            bake_resolution=args.bake_res,
            render_preview=not args.skip_preview,
            save_blend=True,
        )
        for pitem in prop_builds:
            rec_p = _export_and_record(
                item=pitem,
                out_root=out_root,
                build_id=build_id,
                compress=compress,
                is_dry_run=is_dry_run,
            )
            built_assets.append(rec_p)
            _print_asset_summary(rec_p)

    # ------------------------------------------------------------------
    # ZONE: SKYLINE (4 Haussmann Blocks + 360° Horizon Ring + Eiffel Impostor)
    # ------------------------------------------------------------------
    if "skyline" in areas:
        reset_scene(view_transform="AgX", configure_gpu=True, samples=64)
        skyline_builds = build_haussmann_district(
            bake_resolution=args.bake_res,
            render_preview=not args.skip_preview,
            save_blend=True,
        )
        for sitem in skyline_builds:
            rec_s = _export_and_record(
                item=sitem,
                out_root=out_root,
                build_id=build_id,
                compress=compress,
                is_dry_run=is_dry_run,
            )
            built_assets.append(rec_s)
            _print_asset_summary(rec_s)

    total_glb_bytes = sum(a["sizeBytes"] for a in built_assets)
    total_manifest_entries = sum(len(a["manifestEntries"]) for a in built_assets)
    total_assets_bytes = sum(p.stat().st_size for p in ASSETS_DIR.rglob("*") if p.is_file())
    total_assets_mb = round(total_assets_bytes / (1024 * 1024), 4)
    max_single_mb = max((a["sizeMB"] for a in built_assets), default=0.0)
    budget_passed = (max_single_mb <= SINGLE_GLB_BUDGET_MB) and (
        is_dry_run or total_assets_mb <= TOTAL_ASSETS_BUDGET_MB
    )

    if not budget_passed:
        raise RuntimeError(
            f"Size budget violation: maxSingle={max_single_mb:.2f} MB (cap {SINGLE_GLB_BUDGET_MB}), "
            f"totalAssets={total_assets_mb:.2f} MB (cap {TOTAL_ASSETS_BUDGET_MB})"
        )

    elapsed_total = round(time.perf_counter() - t_start, 2)
    report = {
        "schemaVersion": 1,
        "buildId": build_id,
        "version": args.version,
        "dryRun": is_dry_run,
        "compressed": compress,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "elapsedSeconds": elapsed_total,
        "blenderVersion": bpy.app.version_string,
        "gpu": scene_info["gpu"],
        "coordTest": coord_result,
        "areasRequested": areas,
        "assets": [
            {k: v for k, v in a.items() if k != "manifestEntries"}
            for a in built_assets
        ],
        "totals": {
            "glbCount": len(built_assets),
            "manifestEntryCount": total_manifest_entries,
            "totalGlbBytes": total_glb_bytes,
            "totalGlbMB": round(total_glb_bytes / (1024 * 1024), 4),
            "maxSingleGlbMB": round(max_single_mb, 4),
            "totalAssetsDirBytes": total_assets_bytes,
            "totalAssetsDirMB": total_assets_mb,
            "budgetSingleMB": SINGLE_GLB_BUDGET_MB,
            "budgetTotalMB": TOTAL_ASSETS_BUDGET_MB,
            "budgetPassed": budget_passed,
        },
    }

    report_path = out_root / "build_report.json"
    report_path.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"[build_all] Wrote build report: {report_path}")

    if not is_dry_run:
        _update_manifest_non_destructive(build_id=build_id, built_assets=built_assets, compressed=compress)
        print(f"[build_all] Updated manifest.json activeBuild -> {build_id}")
    else:
        print("[build_all] Dry-run mode: assets/models/manifest.json left untouched.")

    print(
        f"[build_all] COMPLETE {build_id} in {elapsed_total}s | "
        f"GLBs={len(built_assets)} (manifest entries={total_manifest_entries}) | "
        f"buildGlbMB={report['totals']['totalGlbMB']:.3f} MB | "
        f"maxSingleMB={max_single_mb:.3f} MB | "
        f"totalAssetsDirMB={total_assets_mb:.3f} MB / {TOTAL_ASSETS_BUDGET_MB:.0f} MB"
    )


if __name__ == "__main__":
    main()
