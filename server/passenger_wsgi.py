"""Entry point for cPanel "Setup Python App" (Phusion Passenger / LiteSpeed).

Passenger does not read .env, so load it here (KEY=VALUE lines, # comments) before Django starts.
Variables already set in the cPanel app's "Environment variables" panel win over .env.
"""

import os
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))

env_file = BASE / ".env"
if env_file.exists():
    for raw in env_file.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "fyrway.settings.prod")

from django.core.wsgi import get_wsgi_application  # noqa: E402

application = get_wsgi_application()
