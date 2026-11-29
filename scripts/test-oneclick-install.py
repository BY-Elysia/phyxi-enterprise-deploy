#!/usr/bin/env python3
"""Exercise the extracted installer on an empty, disposable Ubuntu host with Docker."""
import argparse
import http.cookiejar
import json
import os
from pathlib import Path
import pty
import secrets
import select
import subprocess
import sys
import time
import urllib.request

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('bundle', type=Path)
parser.add_argument('--expect-vllm', action='store_true', help='Verify the optional release image through the executor API')
args = parser.parse_args()
bundle = args.bundle.resolve()
expected_image = None
if args.expect_vllm:
    from offline_vllm import discover
    revision = json.loads((bundle / 'manifest.json').read_text())['revision']
    expected_image = json.loads(discover(bundle, revision).read_text())['image']
if os.geteuid() != 0 or Path('/etc/phyxi').exists() or Path('/srv/phyxi').exists():
    sys.exit('Use a fresh disposable host as root')

password = secrets.token_urlsafe(24)
pid, terminal = pty.fork()
if pid == 0:
    os.execl('/bin/bash', 'bash', str(bundle / 'install.sh'))
output = bytearray()
prompts = ['设置 admin 密码', '再次输入密码']
deadline = time.monotonic() + (1800 if expected_image else 180)
try:
    while time.monotonic() < deadline:
        if select.select([terminal], [], [], 1)[0]:
            try:
                chunk = os.read(terminal, 8192)
            except OSError as e:
                if e.errno != 5:
                    raise
                break
            if not chunk:
                break
            output.extend(chunk)
            if prompts and prompts[0].encode() in output:
                os.write(terminal, password.encode() + b'\n')
                prompts.pop(0)
    else:
        os.kill(pid, 9)
        raise TimeoutError('Installer timed out')
finally:
    os.close(terminal)
    _, status = os.waitpid(pid, 0)
if password.encode() in output:
    sys.exit('Password echoed by installer')
assert status == 0 and not prompts, output.decode(errors='replace')

def service_identity():
    container = subprocess.check_output(['docker', 'inspect', 'phyxi-managed-console-1'])
    state = json.loads(container)[0]['State']
    assert state['Running'] and state['Health']['Status'] == 'healthy'
    subprocess.run(['systemctl', 'is-active', '--quiet', 'phyxi-executor'], check=True)
    return state['StartedAt'], subprocess.check_output(['systemctl', 'show', '-p', 'InvocationID', 'phyxi-executor'])

def check_login():
    base = 'http://127.0.0.1:8765'
    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    req = urllib.request.Request(base + '/api/auth/login', json.dumps({'username':'admin','password':password}).encode(),
                                 {'Content-Type':'application/json', 'Origin':base})
    with client.open(req, timeout=10) as r:
        assert json.load(r)['authenticated']
    with client.open(base + '/api/catalog', timeout=10) as r:
        assert 'records' in json.load(r)
    if expected_image:
        with client.open(base + '/api/images/local?engine=vllm', timeout=30) as r:
            images = json.load(r)['images']
        assert any(row['reference'] == expected_image and row['id'].startswith('sha256:') for row in images), images

check_login()
before = service_identity()
subprocess.run(['bash', str(bundle / 'install.sh')], stdin=subprocess.DEVNULL, check=True, timeout=180)
assert service_identity() == before, 'Repeated installation restarted an existing service'
check_login()
print('PASS: interactive offline install, admin login, executor API, same-version rerun without restart')
