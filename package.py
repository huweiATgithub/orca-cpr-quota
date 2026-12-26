"""Build the same plugin layout for local installs and GitHub releases."""
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).parent
version = json.loads((root / 'orca-plugin.json').read_text())['version']
with ZipFile(root / f'cpr-quota-{version}.zip', 'w') as archive:
    for name in ('orca-plugin.json', 'plugin/worker.mjs', 'plugin/quota.mjs',
                 'settings.html', 'README.md'):
        archive.writestr(ZipInfo(f'cpr-quota/{name}'), (root / name).read_bytes(),
                         compress_type=ZIP_DEFLATED)
