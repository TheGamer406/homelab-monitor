"""Tests del módulo de Minecraft: NBT, parsers de RCON, validación de acciones y mods.

Ejecutar dentro de la imagen:
  docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:test python -m unittest discover -s /tests -v
"""
import gzip
import io
import os
import struct
import sys
import tempfile
import unittest
import zipfile
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, "/app")

from fastapi import HTTPException  # noqa: E402

from executor import mc_ops, nbt  # noqa: E402


# ------------------------------------------------------- escritor NBT de prueba
def _s(v: str) -> bytes:
    b = v.encode()
    return struct.pack(">H", len(b)) + b


def _tag(v):
    if isinstance(v, bool) or (isinstance(v, tuple) and v[0] == "b"):
        return 1, struct.pack(">b", int(v[1] if isinstance(v, tuple) else v))
    if isinstance(v, int):
        return 3, struct.pack(">i", v)
    if isinstance(v, float):
        return 6, struct.pack(">d", v)
    if isinstance(v, tuple) and v[0] == "f":
        return 5, struct.pack(">f", v[1])
    if isinstance(v, str):
        return 8, _s(v)
    if isinstance(v, dict):
        out = b""
        for k, x in v.items():
            t, p = _tag(x)
            out += bytes([t]) + _s(k) + p
        return 10, out + b"\x00"
    if isinstance(v, list):
        if not v:
            return 9, b"\x00" + struct.pack(">i", 0)
        t = _tag(v[0])[0]
        return 9, bytes([t]) + struct.pack(">i", len(v)) + b"".join(_tag(x)[1] for x in v)
    raise TypeError(v)


def dump(d: dict) -> bytes:
    raw = b"\x0a" + _s("") + _tag(d)[1]
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb") as g:
        g.write(raw)
    return buf.getvalue()


PLAYER = {
    "Health": ("f", 17.5), "foodLevel": 18, "XpLevel": 12, "XpP": ("f", 0.25), "Dimension": "minecraft:the_nether",
    "playerGameType": 0, "Pos": [10.4, 64.0, -3.6],
    "Inventory": [{"Slot": ("b", 0), "id": "minecraft:diamond_sword", "count": 1,
                   "components": {"minecraft:damage": 85, "minecraft:enchantments": {"minecraft:sharpness": 3}}},
                  {"Slot": ("b", 9), "id": "minecraft:bread", "count": 32}],
    "equipment": {"head": {"id": "minecraft:iron_helmet", "count": 1}},
    "EnderItems": [],
}


class NBTTest(unittest.TestCase):
    def test_jugador(self):
        d = mc_ops.player_from_nbt(nbt.loads(dump(PLAYER)))
        self.assertEqual(d["health"], 17.5)
        self.assertEqual(d["food"], 18)
        self.assertEqual(d["dimension"], "minecraft:the_nether")
        self.assertEqual(d["gamemode"], "survival")
        self.assertEqual(d["pos"], [10.4, 64.0, -3.6])
        self.assertEqual(len(d["inventory"]), 2)
        sword = d["inventory"][0]
        self.assertEqual((sword["id"], sword["damage"], sword["ench"]), ("minecraft:diamond_sword", 85, {"minecraft:sharpness": 3}))
        self.assertEqual(d["armor"]["head"]["id"], "minecraft:iron_helmet")
        self.assertIsNone(d["armor"]["chest"])

    def test_formato_antiguo(self):
        old = {"Health": ("f", 20.0), "Inventory": [{"Slot": ("b", 103), "id": "minecraft:diamond_helmet", "Count": ("b", 1)},
                                                    {"Slot": ("b", 3), "id": "minecraft:torch", "Count": ("b", 16)}]}
        d = mc_ops.player_from_nbt(nbt.loads(dump(old)))
        self.assertEqual(d["armor"]["head"]["id"], "minecraft:diamond_helmet")
        self.assertEqual([i["id"] for i in d["inventory"]], ["minecraft:torch"])
        self.assertEqual(d["inventory"][0]["count"], 16)

    def test_corrupto(self):
        for raw in (b"", b"\x0a\x00", dump(PLAYER)[:-6], b"\x08\x00\x00\x00\x01a"):
            with self.subTest(raw=raw[:10]), self.assertRaises((nbt.NBTError, EOFError, OSError, struct.error)):
                nbt.loads(raw)

    def test_lista_gigante(self):
        raw = b"\x0a\x00\x00" + b"\x09" + _s("x") + b"\x01" + struct.pack(">i", 1 << 30) + b"\x00"
        with self.assertRaises(nbt.NBTError):
            nbt.loads(raw)


class RconParseTest(unittest.TestCase):
    def test_list(self):
        r = mc_ops.parse_list("There are 3 of a max of 20 players online: Steve, Alex, Ana_99")
        self.assertEqual((r["online"], r["max"], r["names"]), (3, 20, ["Steve", "Alex", "Ana_99"]))
        self.assertEqual(mc_ops.parse_list("There are 0 of a max of 20 players online: ")["names"], [])

    def test_tps(self):
        t = mc_ops.parse_tps("Overworld: 20.000 TPS (12.038 ms/tick)\nOverall: 19.500 TPS (40.1 ms/tick)")
        self.assertEqual(t[1], {"dim": "Overall", "tps": 19.5, "mspt": 40.1})

    def test_entity(self):
        self.assertEqual(mc_ops.parse_entity("X has the following entity data: 20.0f"), 20.0)
        self.assertEqual(mc_ops.parse_entity("X has the following entity data: 7"), 7)
        self.assertEqual(mc_ops.parse_entity('X has the following entity data: "minecraft:overworld"'), "minecraft:overworld")
        self.assertEqual(mc_ops.parse_entity("X has the following entity data: [1.5d, 64.0d, -2.0d]"), [1.5, 64.0, -2.0])
        self.assertIsNone(mc_ops.parse_entity("No entity was found"))
        # respuestas mezcladas de otra conexión: solo cuenta la primera línea y del jugador pedido
        self.assertEqual(mc_ops.parse_entity('A has the following entity data: 20\nA has the following entity data: "x"'), 20)
        self.assertIsNone(mc_ops.parse_entity("B has the following entity data: 3", "A"))

    def test_clean(self):
        self.assertEqual(mc_ops.clean("hola\n\x1b[0m\n"), "hola")


class AccionesTest(unittest.TestCase):
    def C(self, action, player=None, value=None):
        return mc_ops.build(mc_ops.Cmd(name="mc", action=action, player=player, value=value))

    def test_validas(self):
        self.assertEqual(self.C("kick", "Steve", "fuera"), "kick Steve fuera")
        self.assertEqual(self.C("gamemode", "Alex", "creative"), "gamemode creative Alex")
        self.assertEqual(self.C("time", value="night"), "time set night")
        self.assertEqual(self.C("say", value="hola\nop Malo"), "say hola op Malo")  # sin saltos de línea

    def test_rechaza(self):
        for args in (("rm", None, None), ("kick", "Ste ve", None), ("kick", "@a", None), ("op", "x" * 17, None),
                     ("gamemode", "Alex", "god"), ("time", None, "1000; stop"), ("say", None, "   "), ("op", None, None)):
            with self.subTest(args=args), self.assertRaises(HTTPException):
                self.C(*args)

    def test_consola(self):
        for cmd in ("list\nstop", "", "x" * 1001, "say \x00"):
            with self.subTest(cmd=cmd[:10]), self.assertRaises(HTTPException):
                mc_ops.console(mc_ops.Console(name="mc", command=cmd))


class ArchivosTest(unittest.TestCase):
    def setUp(self):
        self.root = os.path.realpath(tempfile.mkdtemp())
        os.makedirs(f"{self.root}/mods")
        self.srv = {"name": "mc", "root": self.root, "running": False, "type": "NEOFORGE"}

    def jar(self, name, toml=None, manifest=""):
        with zipfile.ZipFile(f"{self.root}/mods/{name}", "w") as z:
            if toml is not None:
                z.writestr("META-INF/neoforge.mods.toml", toml)
            z.writestr("META-INF/MANIFEST.MF", manifest)

    def test_propiedades_ocultan_secretos(self):
        with open(f"{self.root}/server.properties", "w") as f:
            f.write("#c\nrcon.password=supersecreto\nmotd=Hola\\: mundo\nonline-mode=false\n")
        p = mc_ops.read_properties(f"{self.root}/server.properties")
        self.assertNotIn("supersecreto", str(p))
        self.assertEqual(p["motd"], "Hola: mundo")

    def test_mods(self):
        self.jar("a.jar", '[[mods]]\nmodId="aa"\nversion="${file.jarVersion}"\ndisplayName="A"\nauthors="Yo"\n', "Implementation-Version: 1.2.3\n")
        self.jar("b.jar.disabled", '[[mods]]\nmodId="bb"\nversion="2.0"\n')
        self.jar("roto.jar", "esto no es toml = = =")
        with open(f"{self.root}/mods/leeme.txt", "w") as f:
            f.write("x")
        mods = {m["file"]: m for m in mc_ops.list_mods(f"{self.root}/mods")}
        self.assertEqual(set(mods), {"a.jar", "b.jar.disabled", "roto.jar"})
        self.assertEqual((mods["a.jar"]["id"], mods["a.jar"]["version"], mods["a.jar"]["enabled"]), ("aa", "1.2.3", True))
        self.assertFalse(mods["b.jar.disabled"]["enabled"])
        self.assertIn("error", mods["roto.jar"])
        self.assertEqual(len(mods["a.jar"]["sha1"]), 40)

    def test_toggle(self):
        self.jar("a.jar", "")
        with mock.patch.object(mc_ops, "_server", return_value=self.srv):
            r = mc_ops.mod_toggle(mc_ops.ModToggle(name="mc", file="a.jar", enabled=False))
            self.assertEqual(r["file"], "a.jar.disabled")
            self.assertTrue(os.path.exists(f"{self.root}/mods/a.jar.disabled"))
            mc_ops.mod_toggle(mc_ops.ModToggle(name="mc", file="a.jar.disabled", enabled=True))
            self.assertTrue(os.path.exists(f"{self.root}/mods/a.jar"))
            for bad in ("../server.properties", "../../etc/x.jar", ".a.jar", "noexiste.jar", "a.txt"):
                with self.subTest(bad=bad), self.assertRaises(HTTPException):
                    mc_ops.mod_toggle(mc_ops.ModToggle(name="mc", file=bad, enabled=False))

    def test_ruta_fuera(self):
        os.symlink("/etc", f"{self.root}/fuera")
        for parts in (("..", "x"), ("fuera", "passwd")):
            with self.subTest(parts=parts), self.assertRaises(HTTPException):
                mc_ops._path(self.srv, *parts)

    def test_solo_contenedores_minecraft(self):
        self.assertTrue(mc_ops._is_mc({"Image": "itzg/minecraft-server:latest", "Labels": {}}))
        self.assertTrue(mc_ops._is_mc({"Image": "otra", "Labels": {"homelab.minecraft": "true"}}))
        self.assertFalse(mc_ops._is_mc({"Image": "itzg/minecraft-server", "Labels": {"homelab.minecraft": "false"}}))
        self.assertFalse(mc_ops._is_mc({"Image": "postgres:16", "Labels": {}}))


if __name__ == "__main__":
    unittest.main()
