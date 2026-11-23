from django.apps import AppConfig


class AutomationConfig(AppConfig):
    name = "automation"

    def ready(self) -> None:
        from . import handlers  # noqa: F401  (registers job kinds)
