"""Конфигурация отдельного сервиса; значения REVIEW_* читаются из окружения."""

from pathlib import Path

from pydantic import SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from .keycloak import validate_config


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="REVIEW_", env_file=".env", extra="ignore")
    database_url: str = "postgresql+psycopg://review:review@127.0.0.1:55581/review"
    web_origin: str = "http://127.0.0.1:5290"
    commit_sha: str = "local"
    api_host: str = "127.0.0.1"
    api_port: int = 8990
    environment: str = "production"
    cookie_secure: bool = True
    storage_dir: Path = Path(".local/attachments")
    web_dist: Path = Path("apps/web/dist")
    s3_bucket: str = ""
    s3_endpoint_url: str = ""
    s3_region: str = ""
    cookie_name: str = "notemora_session"
    site_origin: str = ""
    keycloak_issuer: str = ""
    keycloak_client_id: str = ""
    keycloak_client_secret: SecretStr = SecretStr("")
    keycloak_access_role: str = ""

    @property
    def session_cookie_name(self) -> str:
        """Имя существующей кабинетной cookie сохраняется при включении сайтов."""
        return self.cookie_name

    @model_validator(mode="after")
    def production_transport(self) -> "Settings":
        """Production не запускается с HTTP-сессией; local режим задаётся явно."""
        if self.environment == "production" and (
            not self.cookie_secure or not self.web_origin.startswith("https://")
        ):
            raise ValueError("Production требует HTTPS web_origin и cookie_secure=true")
        if self.web_origin.endswith("/"):
            raise ValueError("web_origin задаётся без завершающего слеша")
        validate_config(
            self.keycloak_issuer,
            self.keycloak_client_id,
            self.keycloak_client_secret.get_secret_value(),
            self.environment == "production",
        )
        if self.keycloak_access_role and not self.keycloak_issuer:
            raise ValueError("Роль Keycloak требует настроенного клиента")
        return self
