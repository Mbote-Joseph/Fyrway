from rest_framework.throttling import AnonRateThrottle, UserRateThrottle


class DefaultUserRateThrottle(UserRateThrottle):
    """600/min per authenticated user across the API (configurable)."""

    scope = "default_user"


class DefaultAnonRateThrottle(AnonRateThrottle):
    scope = "default_anon"
