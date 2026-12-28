"""Add a bounded diagnostic to the GitHub check for failed macOS builds."""
from pathlib import Path
import re
import sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
lines = Path(sys.argv[1]).read_text(encoding="utf-8", errors="replace").splitlines()
# Prefer actual errors over the trailing cargo failure summary.
start = next((i for i, line in enumerate(lines) if re.search(
    r"panicked at|^error[:\[]|^fatal error|failed to bundle|Error failed", line, re.I
)), max(0, len(lines) - 12))
summary = "\n".join(lines[start:start + 16])[:2500]
escaped = summary.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
print(f"::error title=Vedia desktop build::{escaped}")
