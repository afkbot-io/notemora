"""Публичная поставка собирается без приватного registry и production-доступов."""

import json
import re
import unittest
from pathlib import Path

import yaml


class DistributionTests(unittest.TestCase):
    def test_ci_images_have_portable_defaults(self):
        """Штатная сборка не требует корпоративного реестра и агента Kubernetes."""
        config = yaml.safe_load(Path(".gitlab-ci.yml").read_text())
        for job in ("verify:api", "verify:ui", "verify:deploy", "verify:sdk"):
            settings = config[job]
            for item in [settings["image"], *settings.get("services", [])]:
                image = item if isinstance(item, str) else item["name"]
                image = config["variables"].get(image.removeprefix("$"), image)
                self.assertIn(image.split("/")[0], {"docker.io", "mcr.microsoft.com"})
        self.assertFalse(
            Path(".gitlab/agents").exists() and list(Path(".gitlab/agents").rglob("config.yaml"))
        )

    def test_container_includes_build_scripts(self):
        """Сценарии сборки должны попадать в первую стадию Docker вместе с исходниками."""
        build = json.loads(Path("package.json").read_text())["scripts"]["build"]
        stage = Path("Dockerfile").read_text().split("RUN npm run build")[0]
        includes = Path(".dockerignore").read_text().splitlines()
        for script in re.findall(r"node (scripts/[\w.-]+\.mjs)", build):
            with self.subTest(script=script):
                self.assertIn("!" + script, includes)
                self.assertIn("COPY " + script + " ", stage)
                self.assertTrue(Path(script).is_file())

    def test_sdk_is_a_self_contained_unpublished_workspace(self):
        manifest = json.loads(Path("packages/sdk/package.json").read_text())
        self.assertEqual(manifest["name"], "@notemora/sdk")
        self.assertEqual(manifest["version"], "0.1.0")
        self.assertTrue(manifest["private"])
        self.assertNotIn("publishConfig", manifest)
        self.assertEqual(manifest["files"], ["dist"])

    def test_compose_has_its_own_names_and_loopback_ports(self):
        config = yaml.safe_load(Path("compose.yaml").read_text())
        self.assertEqual(config["name"], "notemora")
        self.assertEqual(config["services"]["api"]["image"], "notemora:local")
        self.assertIn("127.0.0.1:5292:8990", config["services"]["api"]["ports"])
        self.assertIn("127.0.0.1:55582:5432", config["services"]["db"]["ports"])

    def test_compose_provides_working_space_for_the_inspector(self):
        """Сборки и профили браузера помещаются в ограниченный tmpfs API."""
        api = yaml.safe_load(Path("compose.yaml").read_text())["services"]["api"]
        self.assertIn("/tmp:size=768m,mode=1777", api["tmpfs"])
        self.assertEqual(api["mem_limit"], "2g")

    def test_ci_checks_code_without_publishing_or_using_repository_secrets(self):
        workflow = yaml.safe_load(Path(".github/workflows/ci.yml").read_text())
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        self.assertTrue({"api", "web", "deployment", "container"} <= workflow["jobs"].keys())
        for job in workflow["jobs"].values():
            self.assertNotIn("environment", job)
        content = Path(".github/workflows/ci.yml").read_text()
        self.assertNotIn("secrets.", content)
        self.assertNotIn("docker push", content)
        self.assertNotIn("npm publish", content)
        self.assertIn("persist-credentials: false", content)


if __name__ == "__main__":
    unittest.main()
