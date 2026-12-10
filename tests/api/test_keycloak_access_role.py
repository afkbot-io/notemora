import pytest
from review_platform.keycloak import require_service_role


@pytest.mark.parametrize("claims", [{}, {"service_roles": "access"}, {"service_roles": ["other"]}])
def test_configured_service_role_rejects_missing_or_invalid_claims(claims):
    with pytest.raises(ValueError):
        require_service_role(claims, "access")


def test_service_role_grants_access_only_when_expected():
    require_service_role({"service_roles": ["access"]}, "access")
    require_service_role({}, "")
