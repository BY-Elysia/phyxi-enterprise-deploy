"""Collect and stage the pinned Ubuntu NVIDIA Container Toolkit packages."""
import hashlib
import json
from pathlib import Path
import shutil
import tempfile
import subprocess

LOCK = json.loads((Path(__file__).resolve().parents[1] / 'console/nvidia-toolkit.json').read_text())
SOURCE = 'https://nvidia.github.io/libnvidia-container/stable/deb'


def packages(arch):
    checksums = LOCK['packages'].get(arch)
    if not checksums:
        raise ValueError(f'No NVIDIA toolkit packages for {arch}')
    return {f"{name}_{LOCK['version']}_{arch}.deb": digest for name, digest in checksums.items()}


def verify(directory, arch):
    for name, expected in packages(arch).items():
        if hashlib.sha256((directory / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f'NVIDIA toolkit checksum mismatch: {name}')


def collect(directory, arch):
    directory.mkdir(parents=True)
    for name in packages(arch):
        subprocess.run(['curl', '--proto', '=https', '--tlsv1.2', '--fail', '--location',
                        '--silent', '--show-error', '--retry', '3', '--max-time', '180',
                        '--output', str(directory / name), f'{SOURCE}/{arch}/{name}'], check=True)
    verify(directory, arch)


def stage(source, parent, arch):
    """Publish verified, root-owned files before switching the executor to this release."""
    target = parent / f"nvidia-toolkit-{LOCK['version']}-{arch}"
    with tempfile.TemporaryDirectory(dir=parent) as temp:
        pending = Path(temp) / 'packages'
        pending.mkdir(mode=0o755)
        for name in packages(arch):
            shutil.copyfile(source / name, pending / name)
            (pending / name).chmod(0o644)
        verify(pending, arch)
        if target.exists():
            verify(target, arch)
        else:
            pending.rename(target)
    return target
