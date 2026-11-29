#!/usr/bin/env python3
import hashlib
import importlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import offline_vllm as offline

builder = importlib.import_module('package-vllm')


class OfflineVolumes(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.release = self.root / 'platform'
        self.release.mkdir()
        self.base = 'phyxi-vllm-v1-linux-amd64'
        self.path = self.root / (self.base + '.json')
        self.archive = b'fake-test-image-coded-in-volumes'
        with patch.object(builder, 'PART_SIZE', 8), patch.object(builder, 'CHUNK', 4):
            parts = builder.write_parts(io.BytesIO(self.archive), self.root, self.base)
        self.data = dict(format='phyxi-vllm-1', platform='linux/amd64', image='vllm/vllm-openai:v1',
                         parts=parts, **dict.fromkeys(('config_id','manifest_id','index_id'), 'sha256:'+'1'*64))
        self.path.write_text(json.dumps(self.data))

    def test_discovery_and_whole_archive(self):
        self.assertIsNone(offline.discover(self.release, '1234567'))
        (self.root / 'phyxi-console-linux-amd64-1234567.zip').touch()
        self.assertEqual(offline.discover(self.release, '1234567'), self.path)
        _, files = offline.read_package(self.path, 'x86_64')
        joined = b''
        for f, digest in files:
            block = f.read_bytes()
            self.assertEqual(hashlib.sha256(block).hexdigest(), digest)
            joined += block
        self.assertEqual(joined, self.archive)
        with self.assertRaisesRegex(ValueError, '架构'):
            offline.read_package(self.path, 'arm64')
        self.path.unlink()
        with self.assertRaisesRegex(ValueError, '清单'):
            offline.discover(self.release, '1234567')

    def test_missing_and_corrupt_volumes_fail_before_load(self):
        part = self.root / (self.base + '.part002')
        with patch.object(offline.images, 'host_arch', return_value='amd64'), \
             patch.object(offline.images, 'inspect', side_effect=subprocess.CalledProcessError(1, 'inspect')), \
             patch.object(offline.subprocess, 'Popen') as load:
            part.write_bytes(b'x' * 8)
            with self.assertRaisesRegex(ValueError, '校验失败'):
                offline.prepare(self.root, '1234567')
            part.unlink()
            with self.assertRaisesRegex(ValueError, '缺失'):
                offline.prepare(self.root, '1234567')
            load.assert_not_called()

    def test_existing_tag_checks_identity(self):
        info = {'Architecture':'amd64', 'Os':'linux', 'Id':self.data['config_id']}
        with patch.object(offline.images, 'host_arch', return_value='amd64'), \
             patch.object(offline.images, 'inspect', return_value=info), \
             patch.object(offline.images, 'config_matches', return_value=False), \
             patch.object(offline.subprocess, 'Popen') as load:
            offline.prepare(self.root, '1234567')
            info['Id'] = 'sha256:' + '2'*64
            with self.assertRaisesRegex(ValueError, '已有同名镜像'):
                offline.prepare(self.root, '1234567')
            load.assert_not_called()


if __name__ == '__main__':
    unittest.main()
