# Bundled third-party dependencies

The original wheels are redistributed unmodified in `vendor/`. Their complete license and copyright notices remain inside each wheel (a ZIP archive). Version, original PyPI download URL and SHA-256 are recorded in `dependencies.lock.json`.

| Distribution | Version | License | License location inside wheel |
|---|---|---|---|
| pypdf | 6.18.1 | BSD-3-Clause | `pypdf-6.18.1.dist-info/licenses/LICENSE` |
| defusedxml | 0.7.1 | Python Software Foundation License | `defusedxml-0.7.1.dist-info/LICENSE` |
| typing_extensions | 4.15.0 | PSF-2.0 | `typing_extensions-4.15.0.dist-info/licenses/LICENSE` |

Upstream project documentation: [pypdf](https://pypdf.readthedocs.io/), [defusedxml](https://github.com/tiran/defusedxml), [typing_extensions](https://github.com/python/typing_extensions).

OFD XML structure is read directly by this skill using the Python standard ZIP library and defusedxml. No OFDRW code or Java dependencies are included. OFD reference: [OFDRW project](https://github.com/ofdrw/ofdrw), implementation of GB/T 33190-2016.
