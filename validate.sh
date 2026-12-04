#!/usr/bin/env bash
# Requires Python 3, jsonschema, and PyYAML.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
python3 - <<'PY'
import json
import os
import re
from pathlib import Path
from urllib.request import urlopen

import jsonschema
import yaml

manifest = json.loads(Path('package.json').read_text())
schema_path = os.environ.get('FRESH_PACKAGE_SCHEMA')
if schema_path:
    schema = json.loads(Path(schema_path).read_text())
else:
    with urlopen(manifest['$schema'], timeout=30) as response:
        schema = json.load(response)
jsonschema.validate(manifest, schema)

assert manifest['type'] == 'bundle', 'This package is a bundle'
for lang in manifest['fresh']['languages']:
    grammar_path = Path(lang['grammar']['file'])
    grammar = yaml.safe_load(grammar_path.read_text())
    assert 'extends' not in grammar, f'{grammar_path}: external grammar inheritance is not supported'
    assert 'main' in grammar['contexts'], f'{grammar_path}: the grammar must have a main context'
    assert grammar['file_extensions'] == lang['grammar']['extensions'], f'{grammar_path}: extension lists differ'
    assert not any(e.startswith('.') for e in lang['grammar']['extensions']), 'Extensions must not start with a dot'
    for rule in lang.get('language', {}).get('editRules', []):
        for key in ('before', 'after'):
            if key in rule:
                re.compile(rule[key])
for plugin in manifest['fresh'].get('plugins', []):
    assert Path(plugin['entry']).is_file(), f"{plugin['entry']}: plugin entry is missing"
assert Path('grammars/LICENSE').is_file(), 'The grammar license is missing'
assert Path('LICENSE').is_file(), 'The package license is missing'
print(f"{manifest['name']}: manifest, grammars and plugin entries are valid")
PY
