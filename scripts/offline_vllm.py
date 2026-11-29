"""Import release vLLM image volumes into the local Docker Engine."""
import hashlib
import importlib
import json
import re
import shutil
import subprocess
from pathlib import Path

images = importlib.import_module('console-image')
CHUNK = 4 * 1024 * 1024
PREFIX = 'phyxi-vllm-'
DIGEST = r'sha256:[a-f0-9]{64}'


def discover(root, revision):
    # Finder and other extractors may put install.sh one directory below the ZIP.
    directories = [root]
    if (root.parent / f'phyxi-console-linux-amd64-{revision[:7]}.zip').is_file():
        directories.append(root.parent)
    packages = []
    for directory in directories:
        files = sorted(directory.glob(PREFIX + '*'))
        manifests = [p for p in files if p.suffix == '.json']
        volumes = {p for p in files if re.search(r'\.part[0-9]+$', p.name)}
        for manifest in manifests:
            volumes -= set(directory.glob(manifest.stem + '.part[0-9]*'))
        if volumes:
            raise ValueError(f'{min(volumes).name} 缺少配套的 .json 清单')
        packages.extend(manifests)
    if len(packages) > 1:
        raise ValueError('发现多个 vLLM 离线包，请只保留要安装的一个版本')
    return packages[0] if packages else None


def read_package(path, arch):
    data = json.loads(path.read_text())
    if data.get('format') != 'phyxi-vllm-1' or data.get('platform') != 'linux/' + images.normalized(arch):
        raise ValueError('vLLM 离线包格式或架构与服务器不匹配')
    reference = data.get('image', '')
    if not re.fullmatch(r'vllm/vllm-openai:v[0-9][a-zA-Z0-9._-]*', reference):
        raise ValueError('无效的 vLLM 镜像名称')
    base = PREFIX + reference.split(':')[1] + '-' + data['platform'].replace('/', '-')
    if path.stem != base or not all(re.fullmatch(DIGEST, data[key]) for key in ('config_id', 'manifest_id', 'index_id')):
        raise ValueError('无效的 vLLM 镜像清单')
    if not isinstance(data['parts'], list) or not data['parts']:
        raise ValueError('清单缺少镜像分卷')
    parts = []
    for i, part in enumerate(data['parts'], 1):
        file = path.with_name(f'{base}.part{i:03}')
        if not file.is_file() or file.stat().st_size != part['size'] or part['size'] <= 0:
            raise ValueError(f'分卷缺失或大小不符：{file.name}')
        if not re.fullmatch(r'[0-9a-f]{64}', part['sha256']):
            raise ValueError(f'无效的分卷摘要：{file.name}')
        parts.append((file, part['sha256']))
    if set(path.parent.glob(base + '.part[0-9]*')) != {file for file, _ in parts}:
        raise ValueError('发现清单以外的 vLLM 分卷，请核对下载版本')
    return data, parts


def matches(info, data):
    if info['Os'] + '/' + info['Architecture'] != data['platform']:
        return False
    if info['Id'] in (data['config_id'], data['index_id'], data['manifest_id']):
        return True
    return images.config_matches(info['Id'], data['config_id'])


def prepare(root, revision):
    path = discover(root, revision)
    if path is None:
        return
    data, parts = read_package(path, images.host_arch())
    reference = data['image']
    try:
        existing = images.inspect(reference)
    except subprocess.CalledProcessError:
        existing = None
    if existing:
        if not matches(existing, data):
            raise ValueError(f'已有同名镜像 {reference}，内容与离线包不同')
        print(f'已存在 {reference}，跳过导入。', flush=True)
        return
    print(f'正在校验 {reference} 的 {len(parts)} 个分卷…', flush=True)
    for file, expected in parts:
        digest = hashlib.sha256()
        with file.open('rb') as stream:
            for block in iter(lambda: stream.read(CHUNK), b''):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError(f'分卷校验失败：{file.name}')
    print(f'正在导入 {reference}…', flush=True)
    with subprocess.Popen(['docker', 'load'], stdin=subprocess.PIPE) as proc:
        try:
            with proc.stdin:
                for file, _ in parts:
                    with file.open('rb') as stream:
                        shutil.copyfileobj(stream, proc.stdin, CHUNK)
        except BaseException:
            proc.kill()
            raise
        if proc.wait():
            raise ValueError('Docker 导入 vLLM 镜像失败')
    if not matches(images.inspect(reference), data):
        raise ValueError('导入后的 vLLM 镜像与清单不一致')
    print(f'{reference} 已就绪。', flush=True)
