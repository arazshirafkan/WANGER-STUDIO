"""The S3 adapter against moto's in-memory S3. No live bucket is contacted."""

import io
import uuid

import boto3
import pytest
from moto import mock_aws
from pydantic import SecretStr

from wanger.config import settings
from wanger.storage import S3Storage


@pytest.fixture
def s3(monkeypatch):
    s = settings()
    for k, v in {
        "s3_bucket": "wanger-test",
        "s3_region": "us-east-1",
        "s3_access_key": SecretStr("a"),
        "s3_secret_key": SecretStr("b"),
        "s3_presign": True,
    }.items():
        monkeypatch.setattr(s, k, v)
    with mock_aws():
        boto3.client("s3", region_name="us-east-1", aws_access_key_id="a", aws_secret_access_key="b").create_bucket(Bucket="wanger-test")
        yield S3Storage()


def test_s3_roundtrip(s3):
    k = f"{uuid.uuid4()}/{uuid.uuid4()}"
    s3.check()
    s3.put(k, io.BytesIO(b"abc" * 100_000), "audio/wav")
    assert b"".join(s3.read(k)) == b"abc" * 100_000
    u = s3.signed_url(k)
    assert "X-Amz-Expires=300" in u and "X-Amz-Signature" in u
    s3.delete(k)
    with pytest.raises(s3.c.exceptions.NoSuchKey):
        s3.read(k)
    with pytest.raises(ValueError):
        s3.read("../x")
