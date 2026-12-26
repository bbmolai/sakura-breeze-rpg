# External Asset Credits & Attribution Log

All external HDRIs and PBR scene assets used in this project must come from verified, license-compliant sources (primarily **CC0 / Public Domain** from [Poly Haven](https://polyhaven.com/)) and be recorded here with exact provenance and disk size upon addition.

## HDRIs (`assets/hdri/`)

| Asset Name | Author / Source URL | License | Resolution / Format | Size | Local Path | Date |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Kloofendal 48d Partly Cloudy (Pure Sky) — 薄云午后 | Greg Zaal & Jarod Guest — https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky | CC0 | 2K Radiance `.hdr` (21 EVs) | 5.20 MB (5,451,493 B) | `assets/hdri/afternoon_2k.hdr` | 2026-12-25 |
| Venice Sunset — 傍晚暖阳 | Greg Zaal — https://polyhaven.com/a/venice_sunset | CC0 | 2K Radiance `.hdr` (19 EVs) | 5.46 MB (5,723,224 B) | `assets/hdri/sunset_2k.hdr` | 2026-12-25 |
| St. Peters Square Night — 城市夜景 | Andreas Mischok — https://polyhaven.com/a/st_peters_square_night | CC0 | 2K Radiance `.hdr` (12 EVs) | 6.54 MB (6,853,286 B) | `assets/hdri/night_2k.hdr` | 2026-12-25 |

## 3D PBR Models (`assets/models/`)

| Asset Name | Author / Source URL | License | Resolution / Format | Size | Local Path | Date |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Brass Vase 03 (Notre-Dame Parvis PBR Test Prop) | Rico Cilliers — https://polyhaven.com/a/brass_vase_03 (packed from Poly Haven 2K glTF + ARM/Normal/Diff into self-contained GLB 2.0 with ARM R-channel wired to `occlusionTexture`) | CC0 | 2K PBR `.glb` (Diffuse + Normal + ARM AO/Roughness/Metallic) | 4.98 MB (5,226,988 B) | `assets/models/build_v0_test/polyhaven_test/brass_vase_03_2k.glb` | 2026-12-25 |
| Coffeemat (Off-Scene KTX2 + Meshopt Decoder Verification Asset) | Roman Red (https://sketchfab.com/OFFcours1) via Three.js `r169` examples — https://cdn.jsdelivr.net/gh/mrdoob/three.js@r169/examples/models/gltf/coffeemat.glb (source: https://sketchfab.com/3d-models/coffeemat-7fb196a40a6e4697aad9ca2f75c8b33d) | CC-BY-4.0 | GLB 2.0 (`KHR_texture_basisu` + `EXT_meshopt_compression` + `KHR_mesh_quantization`) | 4.56 MB (4,780,672 B) | `assets/models/build_v0_test/ktx2_meshopt_verify.glb` | 2026-12-25 |
| Notre-Dame de Paris — Full 252-Piece Destructible Cathedral (`build_v3`) | Authored procedurally in Blender 5.3.1 using Poly Haven CC0 1K PBR textures (`sandstone_blocks_08`, `box_profile_metal_sheet`, `metal_plate_02`, `wood_planks`) + Cycles OPTIX 2048px UV1 AO/Curvature/Rain-Moss bake + procedural stained glass | CC0 | GLB 2.0 (KTX2 BasisU + Meshopt, 117,704 tris, 252 `ND_<id>` nodes) | 11.85 MB (12,426,484 B) | `assets/models/build_v3/cathedral/notre_dame.glb` | 2026-12-26 |
| Notre-Dame de Paris — Pre-Cut Cell Fracture Shards (`build_v3`, On-Demand) | Authored in Blender 5.3.1 via official `cell_fracture` v0.2.1 (`extensions.blender.org`) using Poly Haven CC0 1K PBR textures (`sandstone_blocks_08`, `sandstone_blocks_05`, `box_profile_metal_sheet`, `metal_plate_02`, `wood_planks`) downscaled to 512px KTX2 | CC0 | GLB 2.0 (KTX2 BasisU + Meshopt, 58,072 tris, 252 pieces' `ND_<id>__frag_<nn>` shards) | 9.45 MB (9,914,212 B) | `assets/models/build_v3/cathedral/cathedral_fragments.glb` | 2026-12-26 |

## Runtime Offline Decoders (`libs/basis/`)

| Asset Name | Author / Source URL | License | Resolution / Format | Size | Local Path | Date |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Basis Universal Transcoder JS (`three@0.169.0`) | Three.js / Binomial LLC — https://cdn.jsdelivr.net/npm/three@0.169.0/examples/jsm/libs/basis/basis_transcoder.js | MIT / Apache-2.0 | JS Transcoder Glue | 56.2 KB (57,529 B) | `libs/basis/basis_transcoder.js` | 2026-12-25 |
| Basis Universal Transcoder WASM (`three@0.169.0`) | Three.js / Binomial LLC — https://cdn.jsdelivr.net/npm/three@0.169.0/examples/jsm/libs/basis/basis_transcoder.wasm | MIT / Apache-2.0 | WebAssembly Binary (`.wasm`) | 515.0 KB (527,333 B) | `libs/basis/basis_transcoder.wasm` | 2026-12-25 |
| Meshoptimizer Decoder ES Module (`three@0.169.0`) | Three.js / Arseny Kapoulkine — https://cdn.jsdelivr.net/npm/three@0.169.0/examples/jsm/libs/meshopt_decoder.module.js | MIT | ES Module Decoder (`.js`) | 24.3 KB (24,850 B) | `libs/basis/meshopt_decoder.module.js` | 2026-12-25 |

## PBR Textures (`assets/textures/`)

| Asset Name | Poly Haven URL | License | Resolution | Local Path | Date |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Metal Plate 02 (`metal_plate_02`, Rob Tuytel) | https://polyhaven.com/a/metal_plate_02 | CC0 | 1K PBR (diffuse+nor_gl+rough+metal+ao, 13.53 MB cache) | `blender/work/cache/metal_plate_02/` (embedded in GLB) | 2026-12-26 |
| Sandstone Blocks 08 (`sandstone_blocks_08`, Rob Tuytel) | https://polyhaven.com/a/sandstone_blocks_08 | CC0 | 1K PBR (diffuse+nor_gl+rough+ao, 4.14 MB cache) | `blender/work/cache/sandstone_blocks_08/` (embedded in GLB) | 2026-12-26 |
| Box Profile Metal Sheet (`box_profile_metal_sheet`, Amal Kumar) | https://polyhaven.com/a/box_profile_metal_sheet | CC0 | 1K PBR (diffuse+nor_gl+rough+metal+ao, 13.18 MB cache) | `blender/work/cache/box_profile_metal_sheet/` (embedded in GLB) | 2026-12-26 |
| Brick Wall 09 (`brick_wall_09`, Rob Tuytel, Matterfield) | https://polyhaven.com/a/brick_wall_09 | CC0 | 1K PBR (diffuse+nor_gl+rough+ao, 14.16 MB cache) | `blender/work/cache/brick_wall_09/` (embedded in GLB) | 2026-12-25 |
| Sandstone Blocks 05 (`sandstone_blocks_05`, Rob Tuytel) | https://polyhaven.com/a/sandstone_blocks_05 | CC0 | 1K PBR (diffuse+nor_gl+rough+ao, 6.99 MB cache) | `blender/work/cache/sandstone_blocks_05/` (embedded in GLB) | 2026-12-26 |
| Cobblestone Floor 04 (`cobblestone_floor_04`, Rob Tuytel) | https://polyhaven.com/a/cobblestone_floor_04 | CC0 | 1K PBR (diffuse+nor_gl+rough+ao, 16.12 MB cache) | `blender/work/cache/cobblestone_floor_04/` (embedded in GLB) | 2026-12-25 |
| White Sandstone Blocks 02 (`white_sandstone_blocks_02`, Rob Tuytel) | https://polyhaven.com/a/white_sandstone_blocks_02 | CC0 | 1K PBR (diffuse+nor_gl+rough+ao, 4.75 MB cache) | `blender/work/cache/white_sandstone_blocks_02/` (embedded in GLB) | 2026-12-25 |
| Wood Planks (`wood_planks`, Amal Kumar) | https://polyhaven.com/a/wood_planks | CC0 | 1K PBR (diffuse+nor_gl+rough+ao, 13.31 MB cache) | `blender/work/cache/wood_planks/` (embedded in GLB) | 2026-12-26 |

---
**Phase 5 Cumulative Asset Disk Footprint Total (`assets/`):** `89.21 MB` (`93,539,800 bytes` across `hdri/`, `build_v0_test/`, `build_v1/`, `build_v2/`, `build_v3/`), well within the `150 MB` total budget and `25 MB` single-GLB cap (`max single GLB = 11.85 MB`).
