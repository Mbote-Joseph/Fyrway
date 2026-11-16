from django.conf import settings
from django.core import signing

SALT = "fyrway.attachments.download"


def make_token(file_id, user_id) -> str:
    return signing.TimestampSigner(salt=SALT).sign_object({"f": str(file_id), "u": str(user_id)})


def read_token(token: str) -> dict:
    """Raises signing.BadSignature / SignatureExpired."""
    return signing.TimestampSigner(salt=SALT).unsign_object(token, max_age=settings.ATTACHMENT_LINK_MAX_AGE)
