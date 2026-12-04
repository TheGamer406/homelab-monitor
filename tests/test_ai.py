"""Tests de la sección IA (sesiones de Claude Code): parsers, historial, borrado y validación.

Ejecutar dentro de la imagen:
  docker run --rm -v "$PWD/tests:/tests:ro" homelab-monitor:test python -m unittest discover -s /tests -v
"""
import json
import os
import sys
import tempfile
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
sys.path.insert(0, "/app")

from fastapi import HTTPException  # noqa: E402

from executor import ai_ops  # noqa: E402

SID = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0"
OTHER = "11111111-2222-3333-4444-555555555555"


def _line(**kw) -> str:
    return json.dumps(kw) + "\n"


class Fake:
    """Un host de mentira: /etc/passwd y el ~/.claude de un usuario dentro de un tmp."""

    def __init__(self, users=(("ana", 1000),), with_claude=("ana",)):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        os.makedirs(self.root + "/etc")
        with open(self.root + "/etc/passwd", "w") as f:
            f.write("root:x:0:0:root:/root:/bin/bash\n")
            for name, uid in users:
                f.write(f"{name}:x:{uid}:{uid}::/home/{name}:/bin/bash\n")
                os.makedirs(f"{self.root}/home/{name}", exist_ok=True)
        for name in with_claude:
            os.makedirs(f"{self.root}/home/{name}/.claude/projects", exist_ok=True)
        self.patch = mock.patch.object(ai_ops, "cpath", lambda p: self.root + p)

    def __enter__(self):
        self.patch.start()
        return self

    def __exit__(self, *a):
        self.patch.stop()
        self.tmp.cleanup()

    def session(self, sid=SID, project="-home-ana-proj", lines=None, age=3600):
        d = f"{self.root}/home/ana/.claude/projects/{project}"
        os.makedirs(d, exist_ok=True)
        fp = f"{d}/{sid}.jsonl"
        with open(fp, "w") as f:
            f.writelines(lines or [
                _line(type="user", cwd="/home/ana/proj", gitBranch="main", timestamp="t1",
                      message={"role": "user", "content": "Arregla el login"}),
                _line(type="assistant", message={"content": [{"type": "text", "text": "Hecho"}]}, timestamp="t2"),
                _line(type="ai-title", aiTitle="Arreglar login", sessionId=sid),
            ])
        old = time.time() - age
        os.utime(fp, (old, old))
        return fp


class TestUser(unittest.TestCase):
    def test_single_user_detected(self):
        with Fake():
            self.assertEqual(ai_ops.claude_user()["name"], "ana")

    def test_ambiguous_needs_env(self):
        with Fake(users=(("ana", 1000), ("bea", 1001)), with_claude=("ana", "bea")):
            with self.assertRaises(HTTPException) as c:
                ai_ops.claude_user()
            self.assertEqual(c.exception.status_code, 409)
            with mock.patch.dict(os.environ, {"CLAUDE_USER": "bea"}):
                self.assertEqual(ai_ops.claude_user()["uid"], 1001)

    def test_never_root(self):
        with Fake(), mock.patch.dict(os.environ, {"CLAUDE_USER": "root"}):
            with self.assertRaises(HTTPException):
                ai_ops.claude_user()

    def test_unknown_user(self):
        with Fake(), mock.patch.dict(os.environ, {"CLAUDE_USER": "nadie"}):
            with self.assertRaises(HTTPException):
                ai_ops.claude_user()


class TestParsers(unittest.TestCase):
    def test_panes(self):
        text = "\n".join([
            "hm-ai-x-1\t1700000000\t/home/ana/p\t42\tclaude\tremote-control\t\tMi sesión\t0",
            "hm-ai-x-1\t1700000000\t/home/ana/p\t43\tbash\t\t\t\t0",       # segundo panel: se ignora
            "otra\t1700000000\t/home/ana\t50\tbash\t\t\t\t1",              # tmux ajeno a Claude
            "rc\t1700000001\t/home/ana/q\t60\tclaude\t\t\t\t1",            # Claude abierto a mano
            "hm-ai-r-0f1e2d3c\t1700000002\t/home/ana/p\t70\tnode\tresume\t" + SID + "\tLogin\t0",
        ])
        s = ai_ops.parse_panes(text)
        self.assertEqual([x["name"] for x in s], ["hm-ai-x-1", "rc", "hm-ai-r-0f1e2d3c"])
        self.assertTrue(s[0]["managed"] and s[0]["alive"])
        self.assertFalse(s[1]["managed"])
        self.assertEqual(s[2]["session_id"], SID)
        self.assertFalse(s[2]["alive"])

    def test_url(self):
        scr = "Continue in https://claude.ai/code?environment=env_1\nOr https://claude.ai/code/session_abc more"
        self.assertEqual(ai_ops.find_url(scr), "https://claude.ai/code/session_abc")
        self.assertIsNone(ai_ops.find_url("nada"))

    def test_summarize_title_priority(self):
        d = ai_ops.summarize([
            _line(type="user", cwd="/x", message={"content": "<command-name>/init</command-name>"}),
            _line(type="user", isMeta=True, message={"content": "meta"}),
            _line(type="user", message={"content": [{"type": "text", "text": "hola"}]}),
            _line(type="ai-title", aiTitle="IA"),
            _line(type="custom-title", customTitle="Mío"),
            _line(type="ai-title", aiTitle="IA 2"),
            "no es json\n",
        ])
        self.assertEqual(d["cwd"], "/x")
        self.assertEqual(d["first"], "hola")
        self.assertEqual(d["title"], "Mío")
        self.assertEqual(d["messages"], 3)


class TestHistory(unittest.TestCase):
    def test_lists_and_skips_empty(self):
        with Fake() as f:
            f.session()
            f.session(sid=OTHER, lines=[_line(type="ai-title", aiTitle="vacía")])
            with open(f"{f.root}/home/ana/.claude/projects/-home-ana-proj/notas.jsonl", "w") as x:
                x.write("{}")
            h = ai_ops.history(ai_ops.claude_user())
            self.assertEqual([x["id"] for x in h], [SID])
            self.assertEqual(h[0]["title"], "Arreglar login")
            self.assertEqual(h[0]["cwd"], "/home/ana/proj")

    def test_large_file_reads_ends(self):
        with Fake() as f:
            big = [_line(type="user", cwd="/home/ana/proj", message={"content": "inicio"})]
            big += [_line(type="assistant", message={"content": "x" * 1000})] * 1000
            big += [_line(type="ai-title", aiTitle="Al final")]
            f.session(lines=big)
            h = ai_ops.history(ai_ops.claude_user())[0]
            self.assertEqual((h["first"], h["title"]), ("inicio", "Al final"))


class TestDelete(unittest.TestCase):
    def setUp(self):
        self.no_tmux = mock.patch.object(ai_ops, "sessions", lambda u: [])
        self.no_tmux.start()

    def tearDown(self):
        self.no_tmux.stop()

    def test_bad_id(self):
        with Fake():
            for bad_id in ("../../etc/passwd", "x", SID + "/"):
                with self.assertRaises(HTTPException):
                    ai_ops.delete(ai_ops.Delete(id=bad_id))

    def test_deletes_everything(self):
        with Fake() as f:
            fp = f.session()
            c = f"{f.root}/home/ana/.claude"
            os.makedirs(fp[:-6] + "/subagents")
            os.makedirs(f"{c}/file-history/{SID}")
            os.makedirs(f"{c}/session-env/{SID}")
            os.makedirs(f"{c}/todos")
            open(f"{c}/todos/{SID}-agent-{SID}.json", "w").close()
            open(f"{c}/todos/{OTHER}.json", "w").close()
            with open(f"{c}/history.jsonl", "w") as h:
                h.write(_line(display="a", sessionId=SID) + _line(display="b", sessionId=OTHER) + "roto\n")
            os.chmod(f"{c}/history.jsonl", 0o600)
            r = ai_ops.delete(ai_ops.Delete(id=SID))
            self.assertEqual(r["history_lines"], 1)
            self.assertFalse(os.path.exists(fp) or os.path.exists(fp[:-6]))
            self.assertFalse(os.path.exists(f"{c}/file-history/{SID}"))
            self.assertEqual(os.listdir(f"{c}/todos"), [f"{OTHER}.json"])
            with open(f"{c}/history.jsonl") as h:
                self.assertEqual(h.read(), _line(display="b", sessionId=OTHER) + "roto\n")
            self.assertEqual(os.stat(f"{c}/history.jsonl").st_mode & 0o777, 0o600)

    def test_refuses_recent_or_open(self):
        with Fake() as f:
            f.session(age=0)
            with self.assertRaises(HTTPException) as c:
                ai_ops.delete(ai_ops.Delete(id=SID))
            self.assertEqual(c.exception.status_code, 409)
        with Fake() as f, mock.patch.object(ai_ops, "sessions", lambda u: [{"session_id": SID}]):
            f.session()
            with self.assertRaises(HTTPException):
                ai_ops.delete(ai_ops.Delete(id=SID))

    def test_symlink_not_followed(self):
        with Fake() as f:
            f.session()
            c = f"{f.root}/home/ana/.claude"
            outside = f"{f.root}/importante"
            os.makedirs(outside)
            os.makedirs(f"{c}/file-history", exist_ok=True)
            os.symlink(outside, f"{c}/file-history/{SID}")
            ai_ops.delete(ai_ops.Delete(id=SID))
            self.assertTrue(os.path.isdir(outside))


class TestValidation(unittest.TestCase):
    def test_keys_whitelist(self):
        with Fake():
            with self.assertRaises(HTTPException):
                ai_ops.keys(ai_ops.Keys(name="hm-ai-x", key="C-c"))

    def test_session_name(self):
        with Fake():
            with self.assertRaises(HTTPException):
                ai_ops.check_session(ai_ops.claude_user(), "a;rm -rf /")

    def test_label(self):
        self.assertEqual(ai_ops._label("  hola   mundo ", "x"), "hola mundo")
        self.assertEqual(ai_ops._label("", "x"), "x")
        self.assertEqual(ai_ops._slug("Mate Discreta – página"), "mate-discreta-p-gina")

    def test_start_outside_roots(self):
        with Fake(), mock.patch.object(ai_ops, "claude_bin", lambda u: "/usr/bin/claude"), \
             mock.patch.object(ai_ops, "resolve", side_effect=HTTPException(403, "fuera")):
            with self.assertRaises(HTTPException) as c:
                ai_ops.start(ai_ops.Start(path="/etc"))
            self.assertEqual(c.exception.status_code, 403)


if __name__ == "__main__":
    unittest.main()
