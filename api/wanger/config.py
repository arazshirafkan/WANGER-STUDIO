from functools import lru_cache

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """All configuration comes from the environment (see .env.example). Secrets are never sent to the client or logged."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://wanger:wanger@127.0.0.1:5432/wanger"
    cookie_secure: bool = True
    session_days: int = 30
    registration_open: bool = True
    web_dir: str = ""

    storage: str = "local"  # local | s3
    storage_dir: str = "./data/media"
    s3_bucket: str = ""
    s3_endpoint: str = ""
    s3_region: str = "auto"
    s3_access_key: SecretStr = SecretStr("")
    s3_secret_key: SecretStr = SecretStr("")
    s3_presign: bool = False  # redirect downloads to short-lived signed URLs; needs CORS on the bucket

    max_upload_mb: int = 500
    max_document_mb: int = 8
    user_quota_mb: int = 5000

    anthropic_api_key: SecretStr = SecretStr("")
    anthropic_models: str = "claude-opus-5-6"
    openai_api_key: SecretStr = SecretStr("")
    openai_base_url: str = ""
    openai_models: str = ""
    ai_monthly_limit: int = 50
    ai_timeout_s: float = 90
    ai_max_retries: int = 2


@lru_cache
def settings() -> Settings:
    return Settings()
