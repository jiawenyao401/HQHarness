"""Resolve libraries from the script's own or runtime-activated generation."""
import json
import os
from pathlib import Path
import sys


def _activate_libraries(generation):
    for relative in ('site-packages', 'lib/python/site-packages'):
        libraries = generation / relative
        if libraries.is_dir():
            if str(libraries) not in sys.path:
                sys.path.insert(0, str(libraries))
            return libraries
    return None


def activate_generation_dependencies(script):
    """Prefer package-local wheels; registry scripts use the activated runtime.

    The fallback is the trusted runtime bootstrap environment, never a global
    package search or network install. A nearest generation remains authoritative
    even when incomplete, so another generation cannot override its dependency set.
    """
    for parent in Path(script).resolve().parents:
        if (parent / 'generation.json').is_file():
            return _activate_libraries(parent)
    configured = os.environ.get('AGENTOS_PLUGIN_HUB_DIRECTORY', '').strip()
    if not configured:
        return None
    generation = Path(configured)
    if not generation.is_absolute():
        return None
    try:
        generation = generation.resolve()
        metadata = json.loads((generation / 'generation.json').read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(metadata, dict):
        return None
    return _activate_libraries(generation)
