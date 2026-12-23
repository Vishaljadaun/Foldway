"""Build the browser app with the public settings for a Supabase project."""
import json
import os
from pathlib import Path
from shutil import copytree, ignore_patterns
from urllib.parse import urlparse

root = Path(__file__).resolve().parent
url = os.environ.get("SUPABASE_URL", "").strip().rstrip("/")
key = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "").strip()
if urlparse(url).scheme != "https" or not urlparse(url).hostname:
    raise SystemExit("Set SUPABASE_URL to your hosted project's HTTPS URL.")
if not key.startswith("sb_publishable_"):
    raise SystemExit("Set SUPABASE_PUBLISHABLE_KEY to the project's sb_publishable_ key.")

output = root / "dist"
copytree(root / "public", output, dirs_exist_ok=True, ignore=ignore_patterns("config.js"))
(output / "config.js").write_text(
    f"const CLOUD_URL = {json.dumps(url)};\n"
    f"const PUBLISHABLE_KEY = {json.dumps(key)};\n",
    encoding="utf-8",
)
