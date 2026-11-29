#!/usr/bin/env python3
"""Export the catalog's pinned vLLM image as size-limited, offline Docker volumes."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import tempfile

from offline_vllm import CHUNK, PREFIX

PART_SIZE = 1792 * 1024 * 1024


def blob_path(blob):
    algorithm, digest = blob['digest'].split(':')
    return f'blobs/{algorithm}/{digest}'


def add_docker_metadata(layout, image):
    index_path = layout / 'index.json'
    index = json.loads(index_path.read_text())
    descriptor, = index['manifests']
    manifest = json.loads((layout / blob_path(descriptor)).read_text())
    full_name = 'docker.io/' + image
    descriptor['annotations'] = {'org.opencontainers.image.ref.name': full_name,
                                 'io.containerd.image.name': full_name}
    index_path.write_text(json.dumps(index))
    # Classic Docker reads manifest.json, containerd reads the OCI index.
    entry = {'Config': blob_path(manifest['config']), 'RepoTags': [image],
             'Layers': [blob_path(layer) for layer in manifest['layers']]}
    (layout / 'manifest.json').write_text(json.dumps([entry]))
    return {'config_id': manifest['config']['digest'], 'manifest_id': descriptor['digest'],
            'index_id': 'sha256:' + hashlib.sha256(index_path.read_bytes()).hexdigest()}


def write_parts(stream, directory, base):
    parts = []
    block = stream.read(CHUNK)
    while block:
        digest = hashlib.sha256()
        size = 0
        with (directory / f'{base}.part{len(parts) + 1:03}').open('xb') as out:
            while block:
                out.write(block)
                digest.update(block)
                size += len(block)
                if size == PART_SIZE:
                    break
                block = stream.read(min(CHUNK, PART_SIZE - size))
        parts.append({'size': size, 'sha256': digest.hexdigest()})
        block = stream.read(CHUNK)
    return parts


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='New output directory')
    args = parser.parse_args()
    catalog = Path(__file__).resolve().parents[1] / 'console/image-presets.json'
    preset = next(row for row in json.loads(catalog.read_text()) if row['id'] == 'vllm')
    version = next(row for row in preset['versions'] if row['version'] == preset['default_version'])
    image = version['tag_reference']
    base = PREFIX + version['version'] + '-linux-amd64'
    args.output.mkdir(parents=True, exist_ok=False)
    # Keep incomplete downloads/exports outside the published output.
    with tempfile.TemporaryDirectory(dir=args.output.parent) as temp:
        stage = Path(temp)
        layout = stage / 'layout'
        subprocess.run(['skopeo', '--override-os', 'linux', '--override-arch', 'amd64',
                        'copy', '--retry-times', '4', 'docker://' + version['reference'],
                        'oci:' + str(layout)], check=True)
        identities = add_docker_metadata(layout, image)
        with subprocess.Popen(['tar', '-C', str(layout), '-cf', '-', 'oci-layout', 'index.json',
                               'manifest.json', 'blobs'], stdout=subprocess.PIPE) as proc:
            with proc.stdout:
                parts = write_parts(proc.stdout, stage, base)
            if proc.wait():
                raise RuntimeError('Failed to export vLLM archive')
        manifest = dict(format='phyxi-vllm-1', image=image, platform='linux/amd64',
                        source=version['reference'], parts=parts, **identities)
        manifest_path = stage / (base + '.json')
        manifest_path.write_text(json.dumps(manifest, indent=2) + '\n')
        for volume in sorted(stage.glob(base + '.part*')):
            volume.rename(args.output / volume.name)
        manifest_path.rename(args.output / manifest_path.name)
        print(f'{image}: {len(parts)} volumes, {sum(p["size"] for p in parts)} bytes')


if __name__ == '__main__':
    main()
