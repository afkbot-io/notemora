"""Сбои S3 не раскрывают внутреннюю диагностику и не оставляют ложных вложений."""

import io
from uuid import uuid4

import pytest
from botocore.exceptions import ClientError, EndpointConnectionError
from fastapi import HTTPException
from PIL import Image
from review_platform.models import Attachment
from review_platform.storage import MAX_UPLOAD
from sqlalchemy import select
from sqlalchemy.orm import Session


def test_s3_put_failure_is_recoverable(api, project, monkeypatch):
    client, app = api

    class Offline:
        def put_object(self, **params):
            raise EndpointConnectionError(endpoint_url="https://private.example.test")

    store = app.state.storage
    monkeypatch.setattr(store, "s3", Offline())
    data = io.BytesIO()
    Image.new("RGB", (20, 20)).save(data, "PNG")
    response = client.post(
        f"/api/v1/projects/{project['id']}/attachments",
        files={"file": ("a.png", data.getvalue(), "image/png")},
    )
    assert response.status_code == 503 and "private.example.test" not in response.text
    with Session(app.state.engine) as db:
        assert db.scalar(select(Attachment.id)) is None


def test_storage_missing_or_oversized_object(api, monkeypatch):
    _, app = api
    store = app.state.storage
    body = io.BytesIO(b"x" * (MAX_UPLOAD + 1))

    class Bucket:
        def get_object(self, **params):
            if body.closed:
                raise ClientError({"Error": {"Code": "NoSuchKey"}}, "GetObject")
            return {"Body": body}

    monkeypatch.setattr(store, "s3", Bucket())
    with pytest.raises(HTTPException) as failure:
        store.get(str(uuid4()))
    assert failure.value.status_code == 503
    assert body.closed
    with pytest.raises(FileNotFoundError):
        store.get(str(uuid4()))
