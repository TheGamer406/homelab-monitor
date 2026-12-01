"""Gestión de accesos desde la terminal (útil para crear el primer administrador).

  docker exec -it homelab-monitor python cli.py list
  docker exec -it homelab-monitor python cli.py add-local ana --role viewer
  docker exec -it homelab-monitor python cli.py allow-linux tu-usuario --role admin
  docker exec -it homelab-monitor python cli.py allow-github tu-login --role admin
  docker exec -it homelab-monitor python cli.py passwd ana
  docker exec -it homelab-monitor python cli.py remove github tu-login
"""
import argparse
import getpass
import sys
import time

import access


def ask_password() -> str:
    a = getpass.getpass("Contraseña: ")
    if a != getpass.getpass("Repítela: "):
        sys.exit("Las contraseñas no coinciden")
    return a


def main() -> None:
    ap = argparse.ArgumentParser(description="Accesos de Homelab Monitor")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("list", help="lista las cuentas")
    for cmd, kind in (("add-local", "local"), ("allow-linux", "linux"), ("allow-group", "linux_group"), ("allow-github", "github")):
        p = sub.add_parser(cmd, help=f"crea o actualiza una cuenta {kind}")
        p.add_argument("name")
        p.add_argument("--role", default="viewer", choices=list(access.ROLES))
        p.set_defaults(kind=kind)
    p = sub.add_parser("passwd", help="cambia la contraseña de una cuenta local")
    p.add_argument("name")
    p = sub.add_parser("remove", help="borra una cuenta")
    p.add_argument("kind", choices=access.KINDS)
    p.add_argument("name")
    a = ap.parse_args()
    try:
        if a.cmd == "list":
            for acc in access.store.accounts():
                last = time.strftime("%Y-%m-%d %H:%M", time.localtime(acc["last_login"])) if acc.get("last_login") else "nunca"
                print(f"{acc['kind']:12} {acc['name']:24} {acc['perms'].get('role', '?'):14} "
                      f"{'DESACTIVADA ' if acc.get('disabled') else ''}último acceso: {last}")
        elif a.cmd == "passwd":
            access.store.set_password(a.name, ask_password())
            access.revoke_sessions(kind="local", user=a.name.lower())
            print("Contraseña cambiada (se cerraron sus sesiones)")
        elif a.cmd == "remove":
            access.store.delete(a.kind, a.name)
            access.revoke_sessions(kind=a.kind, user=a.name.lower())
            print("Cuenta borrada")
        else:
            pw = ask_password() if a.kind == "local" and not access.store.find("local", a.name) else None
            access.store.upsert(a.kind, a.name, {"role": a.role}, pw)
            print(f"Listo: {a.kind} {a.name.lower()} -> {a.role}")
    except access.AccessError as e:
        sys.exit(f"Error: {e}")


if __name__ == "__main__":
    main()
