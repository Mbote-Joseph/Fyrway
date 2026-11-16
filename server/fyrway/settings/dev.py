"""Local development settings."""

from .base import *  # noqa: F403
from .base import CORS_ALLOWED_ORIGINS, STATIC_ROOT
from .env import env_bool, env_list

DEBUG = env_bool("DJANGO_DEBUG", True)
ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", ["localhost", "127.0.0.1", "0.0.0.0", "10.0.2.2"])  # noqa: S104 - dev only
# Angular dev server and Android emulator host loopback during development.
CORS_ALLOWED_ORIGINS = [*CORS_ALLOWED_ORIGINS, "http://localhost:4200", "http://127.0.0.1:4200",
                        "http://localhost:4300", "http://localhost:4310"]

# WhiteNoise warns when STATIC_ROOT is missing before the first collectstatic.
STATIC_ROOT.mkdir(parents=True, exist_ok=True)
WHITENOISE_USE_FINDERS = True
