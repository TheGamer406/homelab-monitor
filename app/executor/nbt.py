"""Lector mínimo de NBT (formato binario de Minecraft), solo lectura y sin dependencias.

Sirve para los .dat de jugadores y level.dat (gzip). Devuelve tipos de Python: dict, list,
int, float, str; los arrays de bytes/ints/longs como listas. Tiene límites de profundidad y
tamaño para que un archivo corrupto no tumbe al ejecutor.
"""
from __future__ import annotations

import gzip
import io
import struct
import zlib

MAX_DEPTH = 64
MAX_LIST = 1 << 20
MAX_BYTES = 32 * 1024 * 1024  # descomprimido


class NBTError(ValueError):
    pass


class _Reader:
    def __init__(self, data: bytes):
        self.b = io.BytesIO(data)

    def read(self, n: int) -> bytes:
        d = self.b.read(n)
        if len(d) != n:
            raise NBTError("NBT truncado")
        return d

    def unpack(self, fmt: str):
        return struct.unpack(">" + fmt, self.read(struct.calcsize(">" + fmt)))[0]

    def string(self) -> str:
        n = self.unpack("H")
        return self.read(n).decode("utf-8", "replace")

    def count(self) -> int:
        n = self.unpack("i")
        if n < 0 or n > MAX_LIST:
            raise NBTError("Lista NBT demasiado larga")
        return n

    def payload(self, tag: int, depth: int = 0):
        if depth > MAX_DEPTH:
            raise NBTError("NBT demasiado profundo")
        if tag == 1:
            return self.unpack("b")
        if tag == 2:
            return self.unpack("h")
        if tag == 3:
            return self.unpack("i")
        if tag == 4:
            return self.unpack("q")
        if tag == 5:
            return self.unpack("f")
        if tag == 6:
            return self.unpack("d")
        if tag == 7:
            return list(self.read(self.count()))
        if tag == 8:
            return self.string()
        if tag == 9:
            sub = self.unpack("b")
            n = self.count()
            if sub == 0:
                return []
            return [self.payload(sub, depth + 1) for _ in range(n)]
        if tag == 10:
            out = {}
            while True:
                t = self.unpack("b")
                if t == 0:
                    return out
                name = self.string()
                out[name] = self.payload(t, depth + 1)
        if tag == 11:
            n = self.count()
            return list(struct.unpack(f">{n}i", self.read(4 * n)))
        if tag == 12:
            n = self.count()
            return list(struct.unpack(f">{n}q", self.read(8 * n)))
        raise NBTError(f"Tipo NBT desconocido: {tag}")


def _decompress(raw: bytes) -> bytes:
    if raw[:2] == b"\x1f\x8b":
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as g:
            data = g.read(MAX_BYTES + 1)
    elif raw[:1] == b"\x78":
        d = zlib.decompressobj()
        data = d.decompress(raw, MAX_BYTES + 1)
    else:
        data = raw
    if len(data) > MAX_BYTES:
        raise NBTError("NBT demasiado grande")
    return data


def loads(raw: bytes) -> dict:
    r = _Reader(_decompress(raw))
    tag = r.unpack("b")
    if tag != 10:
        raise NBTError("El NBT no empieza por un compuesto")
    r.string()  # nombre de la raíz (normalmente vacío)
    return r.payload(10)


def load(path: str) -> dict:
    with open(path, "rb") as f:
        raw = f.read(MAX_BYTES + 1)
    return loads(raw)
