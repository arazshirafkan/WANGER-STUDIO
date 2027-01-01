import re
import shutil
from collections.abc import Iterator
from functools import lru_cache
from pathlib import Path
from typing import BinaryIO, Protocol

import boto3
from botocore.config import Config

from .config import settings

KEY = re.compile(r"^[0-9a-f-]{36}/[0-9a-f-]{36}$")  # server-generated uuids only


class Storage(Protocol):
    def put(self, key: str, f: BinaryIO, content_type: str) -> None: ...
    def read(self, key: str) -> Iterator[bytes]: ...
    def delete(self, key: str) -> None: ...
    def signed_url(self, key: str) -> str | None: ...
    def check(self) -> None: ...


def _safe(key: str) -> str:
    if not KEY.match(key):
        raise ValueError("Invalid storage key")
    return key


class LocalStorage:
    def __init__(self, root: str):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def put(self, key: str, f: BinaryIO, content_type: str) -> None:
        p = self.root / _safe(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".part")
        with tmp.open("wb") as o:
            shutil.copyfileobj(f, o, 1 << 20)
        tmp.replace(p)  # readers never see a half-written file

    def read(self, key: str) -> Iterator[bytes]:
        f = (self.root / _safe(key)).open("rb")  # opened now so a missing file fails before the response starts

        def it() -> Iterator[bytes]:
            with f:
                while b := f.read(1 << 18):
                    yield b

        return it()

    def delete(self, key: str) -> None:
        (self.root / _safe(key)).unlink(missing_ok=True)

    def signed_url(self, key: str) -> str | None:
        return None

    def check(self) -> None:
        if not self.root.is_dir():
            raise RuntimeError("Storage directory missing")


class S3Storage:
    """Works with any S3-compatible service, including Cloudflare R2, through its endpoint URL."""

    def __init__(self) -> None:
        s = settings()
        self.bucket, self.presign = s.s3_bucket, s.s3_presign
        self.c = boto3.client(
            "s3",
            endpoint_url=s.s3_endpoint or None,
            region_name=s.s3_region,
            aws_access_key_id=s.s3_access_key.get_secret_value() or None,
            aws_secret_access_key=s.s3_secret_key.get_secret_value() or None,
            config=Config(signature_version="s3v4", retries={"max_attempts": 3}),
        )

    def put(self, key: str, f: BinaryIO, content_type: str) -> None:
        self.c.upload_fileobj(f, self.bucket, _safe(key), ExtraArgs={"ContentType": content_type})

    def read(self, key: str) -> Iterator[bytes]:
        return self.c.get_object(Bucket=self.bucket, Key=_safe(key))["Body"].iter_chunks(1 << 18)

    def delete(self, key: str) -> None:
        self.c.delete_object(Bucket=self.bucket, Key=_safe(key))

    def signed_url(self, key: str) -> str | None:
        return (
            self.c.generate_presigned_url("get_object", Params={"Bucket": self.bucket, "Key": _safe(key)}, ExpiresIn=300)
            if self.presign
            else None
        )

    def check(self) -> None:
        self.c.head_bucket(Bucket=self.bucket)


@lru_cache
def storage() -> Storage:
    return S3Storage() if settings().storage == "s3" else LocalStorage(settings().storage_dir)


def sniff_audio(head: bytes) -> str | None:
    """Decide the type from the bytes; the client's file name and MIME type are not trusted."""
    if head[:4] in (b"RIFF", b"RF64") and head[8:12] == b"WAVE":
        return "audio/wav"
    if head[:4] == b"fLaC":
        return "audio/flac"
    if head[:4] == b"OggS":
        return "audio/ogg"
    if head[4:8] == b"ftyp":
        return "audio/mp4"
    if head[:4] == b"FORM" and head[8:12] in (b"AIFF", b"AIFC"):
        return "audio/aiff"
    if head[:4] == b"\x1aE\xdf\xa3":
        return "audio/webm"
    if head[:3] == b"ID3" or (len(head) > 2 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0 and (head[1] >> 1) & 3 != 0):
        return "audio/mpeg"
    if len(head) > 2 and head[0] == 0xFF and head[1] & 0xF6 == 0xF0:
        return "audio/aac"
    return None
