#!/usr/bin/env python3
"""Ustawia login, haslo i kopie ocen w chmurze w config.js.

Uzycie (pyta o brakujace rzeczy, haslo i token nie pojawiaja sie na ekranie):
    python scripts/konfiguruj.py
    python scripts/konfiguruj.py --login ania --repo mlodyjacky/mapa-dane

Haslo nie jest nigdzie zapisane. W config.js laduje:
- skrot PBKDF2 hasla (do sprawdzenia przy logowaniu),
- token GitHuba zaszyfrowany AES-GCM kluczem z hasla (bez hasla nie da sie go odczytac).
Ta sama procedura jest w lib.js (deriveSecrets / decryptToken).
"""
import argparse
import base64
import getpass
import hashlib
import json
import os
import re
import sys
from pathlib import Path

ITER = 600_000
CONFIG = Path(__file__).resolve().parent.parent / "config.js"


def derive(login: str, password: str, iterations: int = ITER):
    raw = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"),
                              ("kr-v2:" + login.strip().lower()).encode("utf-8"), iterations, 64)
    return raw[:32].hex(), raw[32:]


def encrypt_token(key: bytes, token: str):
    try:
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    except ImportError:
        sys.exit("Brakuje biblioteki: pip install cryptography")
    iv = os.urandom(12)
    data = AESGCM(key).encrypt(iv, token.encode("utf-8"), None)
    return base64.b64encode(iv).decode(), base64.b64encode(data).decode()


def users_block(login: str, auth: str) -> str:
    return "users: {\n    " + json.dumps(login) + ": " + json.dumps(auth) + "\n  }"


def sync_block(repo: str, path: str, iv: str, data: str) -> str:
    return ("sync: {\n"
            f"    repo: {json.dumps(repo)},\n"
            f"    path: {json.dumps(path)},\n"
            f"    iv: {json.dumps(iv)},\n"
            f"    data: {json.dumps(data)}\n"
            "  }")


def update_config(text: str, users: str, sync: str | None) -> str:
    text, n = re.subn(r"users:\s*\{[^}]*\}", lambda m: users, text, count=1)
    if n != 1:
        sys.exit("Nie znalazlem sekcji users w config.js")
    if sync is not None:
        text, n = re.subn(r"sync:\s*\{[^}]*\}", lambda m: sync, text, count=1)
        if n != 1:
            sys.exit("Nie znalazlem sekcji sync w config.js")
    return text


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--login")
    ap.add_argument("--haslo", help="lepiej nie podawac, wtedy zapyta bez wyswietlania")
    ap.add_argument("--repo", help="prywatne repozytorium na oceny, np. mlodyjacky/mapa-dane")
    ap.add_argument("--plik", default="oceny.json", help="nazwa pliku w repozytorium")
    ap.add_argument("--token", help="lepiej nie podawac, wtedy zapyta bez wyswietlania")
    ap.add_argument("--bez-chmury", action="store_true", help="tylko login i haslo")
    ap.add_argument("--config", default=str(CONFIG), help="sciezka do config.js (testy)")
    a = ap.parse_args()

    login = (a.login or input("Login: ")).strip().lower()
    password = a.haslo or getpass.getpass("Haslo (nie widac go przy pisaniu): ")
    if not login or not password:
        sys.exit("Login i haslo nie moga byc puste")

    print("Licze skrot hasla...")
    auth, key = derive(login, password)

    sync = None
    if not a.bez_chmury:
        repo = (a.repo or input("Repozytorium na oceny (np. mlodyjacky/mapa-dane, Enter = pomin): ")).strip()
        if repo:
            token = a.token or getpass.getpass("Token GitHuba (nie widac go przy wklejaniu): ")
            token = token.strip()
            if not token:
                sys.exit("Pusty token")
            iv, data = encrypt_token(key, token)
            sync = sync_block(repo, a.plik, iv, data)
        else:
            sync = sync_block("", a.plik, "", "")

    cfg = Path(a.config)
    cfg.write_text(update_config(cfg.read_text(encoding="utf-8"), users_block(login, auth), sync),
                   encoding="utf-8")
    print(f"Zapisane w {cfg}. Login: {login}"
          + ("" if sync is None or '""' in sync.split("data:")[1] else ", kopia w chmurze: wlaczona"))


if __name__ == "__main__":
    main()
