import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import yaml

spec = importlib.util.spec_from_file_location('helper', Path(__file__).parents[1] / 'scripts/headscale-dns-helper.py')
helper = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helper)


class HelperTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.config = self.root / 'config.yaml'
        self.config.write_text(yaml.safe_dump({'server_url': 'https://headscale.example.com', 'listen_addr': '127.0.0.1:18089', 'derp': {'server': {'enabled': True, 'region_id': 999}}, 'dns': {'base_domain': 'mesh.example.com', 'override_local_dns': True, 'nameservers': {'global': ['1.1.1.1'], 'split': {'existing.example': ['8.8.8.8']}}}}))
        self.calls = []

    def apply(self, policies, health=lambda data: None):
        return helper.apply_policies({'policies': policies, 'revision': helper.current_state(self.config, self.root)['revision']}, self.config, self.root, self.calls.append, health)

    def test_apply_remove_idempotence_preserves_unrelated_config(self):
        state = self.apply({'corp.example.net': ['1.1.1.1', '1.0.0.1']})
        data = yaml.safe_load(self.config.read_text())
        self.assertEqual(data['derp'], {'server': {'enabled': True, 'region_id': 999}})
        self.assertEqual(state['effective']['existing.example'], ['8.8.8.8'])
        self.assertEqual(state['globalNameservers'], [])
        self.assertFalse(state['overrideLocalDns'])
        self.assertEqual(len(self.calls), 2)
        self.assertFalse(self.apply({'corp.example.net': ['1.1.1.1', '1.0.0.1']})['changed'])
        self.assertEqual(len(self.calls), 2)
        self.assertNotIn('corp.example.net', self.apply({})['effective'])

    def test_reject_bad_input_stale_revision_and_protected_domains(self):
        for domain in ['a.com;whoami', '*.a.com', 'a', 'UPPER.com']:
            with self.assertRaises(ValueError):
                self.apply({domain: ['1.1.1.1']})
        for domain in ['example.com', 'headscale.example.com', 'mesh.example.com']:
            with self.assertRaises(ValueError):
                self.apply({domain: ['1.1.1.1']})
        with self.assertRaises(ValueError):
            helper.apply_policies({'revision': 'stale', 'policies': {}}, self.config, self.root)
        with self.assertRaises(ValueError):
            self.apply({'corp.example.net': ['127.0.0.1']})
        self.assertEqual(self.calls, [])

    def test_health_failure_restores_original_config(self):
        original = self.config.read_bytes()
        count = 0
        def health(data):
            nonlocal count
            count += 1
            if count == 1:
                raise RuntimeError('health failed')
        with self.assertRaises(RuntimeError):
            self.apply({'corp.example.net': ['1.1.1.1']}, health)
        self.assertEqual(self.config.read_bytes(), original)
        self.assertEqual(helper.current_state(self.config, self.root)['managed'], {})
        self.assertEqual(len(self.calls), 3)


if __name__ == '__main__':
    unittest.main()
