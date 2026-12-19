"""Commit vision prototype: hold detection, colour grouping and problem proposals.

Pipeline: photo -> detector (vision.detectors) -> colour (vision.color) -> grouping
(vision.grouping) -> versioned JSON (vision.contract). Served locally by vision.server.
"""

__version__ = "0.2.0"
