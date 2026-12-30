#!/usr/bin/env python3
"""Restore the exact binary game assets for local use or GitHub Pages."""
import base64, hashlib, json, lzma, pathlib, shutil, sys

root = pathlib.Path(__file__).resolve().parent
assets = root / '.deploy'
manifest = json.loads((assets / 'manifest.json').read_text())
archive = b''.join(base64.b64decode((root / c).read_text()) for c in manifest['chunks'])
out = (root / sys.argv[1]).resolve() if len(sys.argv) > 1 else root

if out != root:
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for name in ('index.html', 'style.css', '.nojekyll'):
        shutil.copy2(root / name, out / name)
    for name in ('js', 'vendor', 'assets'):
        shutil.copytree(root / name, out / name)

for f in manifest['files']:
    data = archive[f['offset']:f['offset'] + f['length']]
    if f['encoding'] == 'xz':
        data = lzma.decompress(data)
    if hashlib.sha256(data).hexdigest() != f['sha256']:
        raise SystemExit('Checksum mismatch: ' + f['path'])
    dest = out / f['path']
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
print(f"Restored {len(manifest['files'])} binary assets into {out}")
