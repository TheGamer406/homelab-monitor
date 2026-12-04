"""Tests de las partes del ejecutor que protegen el host.

Ejecutar dentro de la imagen (trae las dependencias):
  docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:latest python -m unittest discover -s /tests -v
"""
import importlib
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, "/app")

TMP = tempfile.mkdtemp()
os.environ["HOST_ROOT"] = TMP
os.environ["FILE_ROOTS"] = "/data"

from fastapi import HTTPException  # noqa: E402

from executor import files_ops, firewall_ops, host, systemd_ops  # noqa: E402

# otro test pudo importar el ejecutor antes con otro HOST_ROOT: recargar con el de aquí
importlib.reload(host)
importlib.reload(files_ops)


class FilesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.makedirs(f"{TMP}/data/docs")
        os.makedirs(f"{TMP}/etc")
        open(f"{TMP}/etc/shadow", "w").close()
        os.symlink("/etc", f"{TMP}/data/fuera")          # absoluto: debe resolverse contra HOST_ROOT
        os.symlink("docs", f"{TMP}/data/dentro")         # relativo, dentro de la raíz
        os.symlink("../../etc", f"{TMP}/data/docs/sube")  # relativo que escapa

    def test_dentro(self):
        self.assertEqual(files_ops.resolve("/data/docs")[0], "/data/docs")
        self.assertEqual(files_ops.resolve("/data/dentro")[0], "/data/docs")

    def test_escapes(self):
        for p in ("/data/../etc/shadow", "/data/fuera/shadow", "/data/docs/sube/shadow", "/etc", "relativa"):
            with self.subTest(p=p), self.assertRaises(HTTPException):
                files_ops.resolve(p)

    def test_symlink_absoluto_es_del_host(self):
        self.assertEqual(files_ops.host_realpath("/data/fuera"), "/etc")

    def test_nombres(self):
        for bad in ("", ".", "..", "a/b", "x\x00", "a" * 300):
            with self.subTest(bad=bad), self.assertRaises(HTTPException):
                files_ops.check_name(bad)
        self.assertEqual(files_ops.check_name(" foto.jpg "), "foto.jpg")

    def test_editor(self):
        with open(f"{TMP}/data/docs/conf.env", "w") as f:
            f.write("A=1\n")
        os.chmod(f"{TMP}/data/docs/conf.env", 0o640)
        r = files_ops.read_file("/data/docs/conf.env")
        w = files_ops.write_file(files_ops.Write(path="/data/docs/conf.env", content="A=2\n", version=r["version"]))
        self.assertEqual(open(f"{TMP}/data/docs/conf.env").read(), "A=2\n")
        self.assertEqual(os.stat(f"{TMP}/data/docs/conf.env").st_mode & 0o777, 0o640)   # conserva permisos
        with self.assertRaises(HTTPException):                     # versión vieja -> conflicto (aunque sea en el mismo ms)
            files_ops.write_file(files_ops.Write(path="/data/docs/conf.env", content="A=3\n", version=r["version"]))
        files_ops.write_file(files_ops.Write(path="/data/docs/conf.env", content="A=4\n", version=w["version"]))
        with self.assertRaises(HTTPException):                     # no se escribe fuera de las raíces
            files_ops.write_file(files_ops.Write(path="/data/fuera/x", content="x", create=True))
        with open(f"{TMP}/data/docs/bin", "wb") as f:
            f.write(b"\x00\x01binario")
        with self.assertRaises(HTTPException):                     # binarios no
            files_ops.read_file("/data/docs/bin")

    def test_no_borra_raiz(self):
        with self.assertRaises(HTTPException):
            files_ops.delete(files_ops.Target(path="/data"))


class FirewallTest(unittest.TestCase):
    SAMPLE = """Status: active

     To                         Action      From
     --                         ------      ----
[ 1] 22/tcp                     ALLOW IN    Anywhere                   # ssh
[ 2] Anywhere on tailscale0     ALLOW IN    Anywhere
[ 3] 80,443/tcp                 ALLOW IN    Anywhere
[ 4] 3000/tcp on tailscale0     ALLOW IN    Anywhere
[ 5] 22/tcp (v6)                ALLOW IN    Anywhere (v6)              # ssh
"""

    def test_parse(self):
        r = firewall_ops.parse_numbered(self.SAMPLE)
        self.assertEqual([x["num"] for x in r], [1, 2, 3, 4, 5])
        self.assertEqual(r[0]["comment"], "ssh")
        self.assertTrue(r[4]["v6"])
        self.assertEqual(firewall_ops.rule_ports(r[2]["to"]), ({80, 443}, "tcp", None))

    def test_lifelines(self):
        r = {x["num"]: x for x in firewall_ops.parse_numbered(self.SAMPLE)}
        life = {n: firewall_ops.is_lifeline(x, {22}) for n, x in r.items()}
        self.assertEqual(life, {1: True, 2: True, 3: False, 4: False, 5: True})

    def test_build(self):
        R = firewall_ops.Rule
        self.assertEqual(firewall_ops.build_rule(R(port=3000, source="tailscale")),
                         ["ufw", "allow", "in", "on", "tailscale0", "to", "any", "port", "3000", "proto", "tcp", "comment", "homelab"])
        cmd = firewall_ops.build_rule(R(port=80, comment="web; rm -rf / `x`"))
        self.assertEqual(cmd[-1], "homelab: web rm -rf / x")
        for bad in (R(port=0), R(port=70000), R(port=1, proto="icmp"), R(port=1, source="cidr", cidr="x"), R(port=1, action="reject")):
            with self.subTest(bad=bad), self.assertRaises(HTTPException):
                firewall_ops.build_rule(bad)


class SystemdTest(unittest.TestCase):
    def test_nombres(self):
        self.assertEqual(systemd_ops.check_unit("smbd"), "smbd.service")
        for bad in ("a b", "x;reboot", "$(id).service", "../x.service"):
            with self.subTest(bad=bad), self.assertRaises(HTTPException):
                systemd_ops.check_unit(bad)

    def test_protegidos(self):
        self.assertEqual(systemd_ops.protection("tailscaled.service"), "all")
        self.assertEqual(systemd_ops.protection("systemd-journald.service"), "all")
        self.assertEqual(systemd_ops.protection("ssh.service"), "stop")
        self.assertIsNone(systemd_ops.protection("smbd.service"))


if __name__ == "__main__":
    unittest.main()
