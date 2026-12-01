"""Tests del correo (Resend): configuración y avisos de alertas, sin llamar a la API real."""
import asyncio
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, "/app")
os.environ.update(MAIL_CONFIG=os.path.join(tempfile.mkdtemp(), "mail.json"), RESEND_API_KEY="re_test")

import mail  # noqa: E402

SENT = []


async def fake_send(frm, to, subject, text, html=None, tags=None):
    SENT.append(subject)
    return {"id": "x"}


mail.send = fake_send
A = {"level": "crit", "msg": "Disco / al 95%"}
W = {"level": "warn", "msg": "RAM al 85%"}


class MailTest(unittest.TestCase):
    def test_config(self):
        with self.assertRaises(mail.MailError):
            mail.save_config({"enabled": True, "to": "yo@x.com"})                    # falta remitente
        with self.assertRaises(mail.MailError):
            mail.save_config({"from": "x\r\nBcc: otro@x.com", "to": "yo@x.com"})     # inyección de cabeceras
        with self.assertRaises(mail.MailError):
            mail.save_config({"from": "a@b.com", "to": "no-es-correo"})
        c = mail.save_config({"enabled": True, "from": "Homelab <a@b.com>", "to": "yo@x.com, otro@x.com",
                              "levels": ["crit", "raro"], "cooldown_min": 1})
        self.assertEqual((c["to"], c["levels"], c["cooldown_min"]), (["yo@x.com", "otro@x.com"], ["crit"], 5))

    def test_notifier(self):
        mail.save_config({"enabled": True, "from": "a@b.com", "to": "yo@x.com", "levels": ["crit"],
                          "send_resolved": True, "cooldown_min": 60})
        n, run = mail.Notifier(), lambda cur: asyncio.run(n.tick(cur, None, lambda *a: None))
        SENT.clear()
        run({"srv": {A["msg"]: A}})                       # primera vuelta: lo que ya había no se avisa
        self.assertEqual(SENT, [])
        run({"srv": {}})
        run({"srv": {A["msg"]: A, W["msg"]: W}})          # nueva crítica -> correo; el aviso (warn) no
        self.assertEqual(len(SENT), 1)
        self.assertIn("Disco", SENT[0])
        run({"srv": {}})                                  # se resuelve -> correo de resuelto
        self.assertIn("Resuelto", SENT[1])
        run({"srv": {A["msg"]: A}})                       # vuelve antes del cooldown -> no se repite
        self.assertEqual(len(SENT), 2)


if __name__ == "__main__":
    unittest.main()
