"""Tests del control de acceso (permisos, contraseñas, sesiones, filtrado de datos).

  docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:latest python -m unittest discover -s /tests -v
"""
import crypt
import os
import sys
import tempfile
import time
import unittest
import warnings

warnings.filterwarnings("ignore", category=DeprecationWarning)
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, "/app")

TMP = tempfile.mkdtemp()
os.makedirs(f"{TMP}/etc")
os.environ.update(HOSTFS=TMP, ACCESS_FILE=f"{TMP}/access.yml", SESSIONS_FILE=f"{TMP}/sessions.json")
H = crypt.crypt("clave", "$y$j9T$F5Jx5fExrKuPp53xLKQ..1$")
open(f"{TMP}/etc/passwd", "w").write("root:x:0:0::/root:/bin/sh\nana:x:1001:1001:Ana,,,:/h:/bin/sh\n"
                                     "pedro:x:1002:1002::/h:/bin/sh\nlock:x:1003:1003::/h:/bin/sh\n")
open(f"{TMP}/etc/group", "w").write("ana:x:1001:\npedro:x:1002:\nhomelab:x:2000:pedro\n")
open(f"{TMP}/etc/shadow", "w").write(f"root:{H}:1::::::\nana:{H}:1::::::\npedro:{H}:1::::::\nlock:!{H}:1::::::\n")
open(f"{TMP}/access.yml", "w").write("""
users:
  root: admin
  lock: admin
  ana: { view: [overview, containers], manage: [files], files: [/srv/ana] }
groups:
  homelab: operator
""")

import access  # noqa: E402


class AccessTest(unittest.TestCase):
    def test_passwords(self):
        self.assertTrue(access.check_password("ana", "clave"))
        self.assertFalse(access.check_password("ana", "otra"))
        self.assertFalse(access.check_password("lock", "clave"))     # cuenta bloqueada
        self.assertFalse(access.check_password("nadie", "clave"))    # no existe
        self.assertFalse(access._DUMMY_HASH.startswith("*"))         # el señuelo cuesta lo mismo que uno real

    def test_permisos(self):
        self.assertIsNone(access.user_perms("root"))                  # root nunca
        self.assertIsNone(access.user_perms("nadie"))
        a = access.user_perms("ana")
        self.assertEqual(a.view, {"overview", "containers"})
        self.assertEqual(a.manage, {"files"})
        self.assertEqual(a.files, ["/srv/ana"])
        p = access.user_perms("pedro")                                 # por grupo
        self.assertEqual(p.role, "operator")
        self.assertEqual(p.manage, {"containers", "services"})

    def test_sesiones(self):
        t = access.new_session("ana", "1.2.3.4")
        self.assertEqual(access.session_user(t), "ana")
        self.assertIsNone(access.session_user("inventada"))
        self.assertNotIn(t, open(f"{TMP}/sessions.json").read())     # en disco solo el hash
        access.end_session(t)
        self.assertIsNone(access.session_user(t))

    def test_bloqueo(self):
        for _ in range(5):
            access.add_fail("user:x")
        self.assertGreater(access.blocked_for("user:x"), 0)
        self.assertEqual(access.blocked_for("user:y"), 0)

    def test_filtrado(self):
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
        self.assertEqual(f["disks"], [])
        self.assertEqual([a["section"] for a in f["alerts"]], ["containers"])
        self.assertIs(access.filter_snapshot(snap, access.ADMIN()), snap)


if __name__ == "__main__":
    unittest.main()
