# Third-party notices

This skill bundles unmodified official HatchZip 0.1.9 release binaries for macOS,
including their bundled README, license files, manual and completions. HatchZip:
https://github.com/xevrion/hatchzip/tree/v0.1.9

HatchZip is MIT OR Apache-2.0 licensed. RAR decompression includes UnRAR, whose
license allows decompression but prohibits using the code to develop a RAR-compatible
archiver. Copies of all three licenses are included here and inside each vendor directory.

Small synthetic test archives and associated fixture-generation files were copied
from the same project's official source (commit recorded in provenance.json), under
the project's MIT OR Apache-2.0 terms. No user documents or credentials are bundled.

The bundled native decoders are compiled into HatchZip. Its Cargo.lock and build
definitions are available in the pinned upstream source; use that source for the
full dependency tree. The adapter uses only Python's standard library; there is no
runtime package installer or update/download operation in this skill.
