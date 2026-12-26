"""Cycles GPU setup for Blender 5.3.1 (OPTIX preferred, CUDA fallback, CPU fallback)."""

from __future__ import annotations

import bpy


def configure_cycles_gpu(
    scene: bpy.types.Scene | None = None,
    prefer_backend: str = "OPTIX",
    samples: int = 64,
    use_denoising: bool = True,
) -> dict:
    """Configure Cycles render engine to use the preferred GPU compute backend.

    On RTX GPUs (e.g. NVIDIA GeForce RTX 5060 Laptop GPU), selects OPTIX and
    explicitly disables CPU / other backends so Cycles renders and bakes solely
    on the OPTIX GPU.

    Returns a device report dict: ``{engine, device, backend, devices, denoising, denoiser}``.
    """
    if scene is None:
        scene = bpy.context.scene

    scene.render.engine = "CYCLES"

    cycles_addon = bpy.context.preferences.addons.get("cycles")
    active_backend = "CPU"
    active_devices: list[str] = []

    if cycles_addon is not None:
        prefs = cycles_addon.preferences
        candidates: list[str] = []
        for cand in (prefer_backend.upper(), "OPTIX", "CUDA"):
            if cand in ("OPTIX", "CUDA", "HIP", "ONEAPI") and cand not in candidates:
                candidates.append(cand)

        selected_backend: str | None = None
        for backend in candidates:
            try:
                prefs.compute_device_type = backend
                prefs.get_devices()
            except Exception:
                continue

            matching = [d for d in prefs.devices if d.type == backend]
            if matching:
                selected_backend = backend
                break

        if selected_backend is not None:
            # Enable ONLY the selected GPU backend devices (disable CPU, iGPU, etc.)
            for dev in prefs.devices:
                dev.use = dev.type == selected_backend
                if dev.use:
                    active_devices.append(dev.name)
            scene.cycles.device = "GPU"
            active_backend = selected_backend
        else:
            try:
                prefs.compute_device_type = "NONE"
                prefs.get_devices()
            except Exception:
                pass
            for dev in prefs.devices:
                dev.use = dev.type == "CPU"
                if dev.use:
                    active_devices.append(dev.name)
            scene.cycles.device = "CPU"
            active_backend = "CPU"
    else:
        scene.cycles.device = "CPU"
        active_backend = "CPU"

    scene.cycles.samples = max(1, int(samples))
    if hasattr(scene.cycles, "use_adaptive_sampling"):
        scene.cycles.use_adaptive_sampling = True
    if hasattr(scene.cycles, "adaptive_threshold"):
        scene.cycles.adaptive_threshold = 0.02

    scene.cycles.use_denoising = bool(use_denoising)
    denoiser_name = None
    if use_denoising and hasattr(scene.cycles, "denoiser"):
        preferred_denoisers = (
            ("OPTIX", "OPENIMAGEDENOISE") if active_backend == "OPTIX" else ("OPENIMAGEDENOISE",)
        )
        for den in preferred_denoisers:
            try:
                scene.cycles.denoiser = den
                denoiser_name = den
                break
            except Exception:
                continue

    return {
        "engine": scene.render.engine,
        "device": scene.cycles.device,
        "backend": active_backend,
        "devices": active_devices,
        "denoising": bool(scene.cycles.use_denoising),
        "denoiser": denoiser_name,
    }
