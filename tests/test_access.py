"""Tests del control de acceso (cuentas, contraseñas, sesiones, permisos, filtrado de datos).

  docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:latest python -m unittest discover -s /tests -v
"""
import crypt
import os
import sys
import tempfile
import unittest
import warnings

warnings.filterwarnings("ignore", category=DeprecationWarning)
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, "/app")

TMP = tempfile.mkdtemp()
os.makedirs(f"{TMP}/etc")
os.environ.update(HOSTFS=TMP, ACCESS_STORE=f"{TMP}/access.json", ACCESS_FILE=f"{TMP}/access.yml",
                  SESSIONS_FILE=f"{TMP}/sessions.json")
H = crypt.crypt("clave-linux", "$y$j9T$F5Jx5fExrKuPp53xLKQ..1$")
open(f"{TMP}/etc/passwd", "w").write("root:x:0:0::/root:/bin/sh\nana:x:1001:1001:Ana,,,:/h:/bin/sh\n"
                                     "pedro:x:1002:1002::/h:/bin/sh\nlock:x:1003:1003::/h:/bin/sh\n")
open(f"{TMP}/etc/group", "w").write("ana:x:1001:\npedro:x:1002:\nhomelab:x:2000:pedro\n")
open(f"{TMP}/etc/shadow", "w").write(f"root:{H}:1::::::\nana:{H}:1::::::\npedro:{H}:1::::::\nlock:!{H}:1::::::\n")
# config antigua: se importa sola la primera vez
open(f"{TMP}/access.yml", "w").write("users:\n  ana: admin\ngroups:\n  homelab: operator\n")

import access  # noqa: E402

S = access.store


class AccessTest(unittest.TestCase):
    def test_1_migracion(self):
        kinds = {(a["kind"], a["name"]) for a in S.accounts()}
        self.assertEqual(kinds, {("linux", "ana"), ("linux_group", "homelab")})

    def test_2_login_linux(self):
        self.assertEqual(access.authenticate("ana", "clave-linux"), ("linux", "ana"))
        self.assertIsNone(access.authenticate("ana", "otra"))
        self.assertEqual(access.authenticate("pedro", "clave-linux"), ("linux", "pedro"))   # por grupo
        self.assertIsNone(access.authenticate("root", "clave-linux"))                       # root nunca
        self.assertIsNone(access.authenticate("lock", "clave-linux"))                       # bloqueado y sin acceso
        self.assertEqual(access.principal("linux", "pedro")["perms"].manage, {"containers", "services"})

    def test_3_cuentas_locales(self):
        with self.assertRaises(access.AccessError):
            S.upsert("local", "corta", {"role": "viewer"}, "123")                          # contraseña débil
        self.assertIsNone(S.find("local", "corta"))                                          # y no queda creada
        S.upsert("local", "invitada", {"role": "personalizado", "view": ["containers"], "manage": ["files"],
                                       "files": ["/srv/x"]}, "una-clave-larga")
        self.assertEqual(access.authenticate("invitada", "una-clave-larga"), ("local", "invitada"))
        self.assertIsNone(access.authenticate("invitada", "mala"))
        p = access.principal("local", "invitada")["perms"]
        self.assertEqual((p.view, p.manage, p.files), ({"overview", "containers"}, {"files"}, ["/srv/x"]))
        self.assertNotIn("una-clave-larga", open(f"{TMP}/access.json").read())
        S.set_disabled("local", "invitada", True)
        self.assertIsNone(access.authenticate("invitada", "una-clave-larga"))
        self.assertIsNone(access.principal("local", "invitada"))                            # revocación inmediata

    def test_4_validaciones(self):
        for kind, name in (("linux", "root"), ("linux", "noexiste"), ("linux_group", "nogrupo"),
                           ("github", "-malo"), ("local", "Con Espacio"), ("raro", "x")):
            with self.subTest(kind=kind, name=name), self.assertRaises(access.AccessError):
                S.upsert(kind, name, {"role": "viewer"}, "una-clave-larga" if kind == "local" else None)
        with self.assertRaises(access.AccessError):
            S.upsert("linux", "pedro", {"role": "viewer", "files": ["../etc"]})

    def test_5_siempre_un_admin(self):
        with self.assertRaises(access.AccessError):
            S.delete("linux", "ana")                                                         # único admin
        with self.assertRaises(access.AccessError):
            S.upsert("linux", "ana", {"role": "viewer"})                                     # degradarlo
        with self.assertRaises(access.AccessError):
            S.set_disabled("linux", "ana", True)
        self.assertEqual(access.principal("linux", "ana")["perms"].role, "admin")

    def test_6_github(self):
        S.upsert("github", "TheUser", {"role": "viewer"})
        self.assertIsNotNone(access.github_account("theuser", 42))
        self.assertIsNone(access.github_account("theuser", 99))       # otra persona con el nombre renombrado
        self.assertIsNone(access.github_account("otro", 1))

    def test_7_sesiones(self):
        t = access.new_session("linux", "ana", "1.2.3.4")
        self.assertEqual(access.session_of(t), ("linux", "ana"))
        self.assertIsNone(access.session_of("inventada"))
        self.assertNotIn(t, open(f"{TMP}/sessions.json").read())
        sid = next(s["id"] for s in access.list_sessions() if s["user"] == "ana")
        access.revoke_sessions(sid=sid)
        self.assertIsNone(access.session_of(t))

    def test_8_bloqueo(self):
        for _ in range(5):
            access.add_fail("user:x")
        self.assertGreater(access.blocked_for("user:x"), 0)
        self.assertEqual(access.blocked_for("user:y"), 0)

    def test_9_filtrado(self):
        snap = {"containers": {"available": True, "items": [{"name": "db"}], "running": 1, "total": 1},
                "processes": {"count": 3, "threads": 9, "top": [{"pid": 1}]},
                "network": {"interfaces": [1], "listening": [1], "tailscale": {"peers": [1]}, "public_ip": "1.1.1.1"},
                "disks": [1], "disk_io": {"devices": [1]}, "temps": [1], "gpus": [1], "cpu": {"per_core": [1]},
                "alerts": [{"section": "containers"}, {"section": "storage"}]}
        f = access.filter_snapshot(snap, access.Perms("x", ["containers", "alerts"], []))
        self.assertEqual(f["containers"]["items"], [{"name": "db"}])
        self.assertEqual(f["processes"]["top"], [])
        self.assertEqual(f["network"]["listening"], [])
        self.assertIsNone(f["network"]["public_ip"])
        self.assertEqual([a["section"] for a in f["alerts"]], ["containers"])
        self.assertIs(access.filter_snapshot(snap, access.perms_from("admin")), snap)


if __name__ == "__main__":
    unittest.main()
