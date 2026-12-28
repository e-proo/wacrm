import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import gate


class GateTest(unittest.TestCase):
    def test_modified_and_removed_history(self):
        p = "supabase/migrations/003_one.sql"
        for new in ({}, {p: "new"}):
            self.assertTrue(gate.assess("wacrm", {p: "old"}, new)[2])

    def test_new_migration_needs_replay(self):
        name = "supabase/migrations/20261010101010_new.sql"
        _, reviews, errors = gate.assess("wacrm", {}, {name: "new"})
        self.assertFalse(errors)
        self.assertTrue(any("replay" in r for r in reviews))

    def test_combined_impact(self):
        for project, path, terms in [
            ("pos", "app/Controllers/CustomerCollection.php", ["rollback", "denied"]),
            ("wacrm", "src/app/api/broadcast/route.ts", ["duplicate", "denied"]),
        ]:
            _, reviews, _ = gate.assess(project, {}, {path: 1})
            for term in terms:
                self.assertIn(term, " ".join(reviews))

    def test_unknown_path_requires_review(self):
        self.assertIn("unknown", " ".join(gate.assess("pos", {"legacy": 1}, {})[1]))

    def test_missing_guide_and_skill(self):
        errors = gate.structural({}, lambda _: "")
        self.assertTrue(any("AGENTS.md" in e for e in errors))
        self.assertTrue(any("product-ux-architect" in e for e in errors))

    def test_broken_local_reference(self):
        path = gate.ROOT + gate.SKILLS[0] + "/SKILL.md"
        errors = gate.structural({path: [b"100644", b"blob", b"id"]},
                                 lambda _: "[x](references/missing.md)")
        self.assertTrue(any("unresolved link" in e for e in errors))

    def test_only_full_ids(self):
        for bad in ("HEAD", "", "--help", "a" * 39, " " * 40):
            with self.assertRaises(ValueError):
                gate.revision(bad)

    def test_committed_snapshot(self):
        before = Path.cwd()
        clean = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        clean.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
        with patch.dict(os.environ, clean, clear=True), tempfile.TemporaryDirectory() as tmp:
            try:
                os.chdir(tmp)
                def run(*args):
                    return subprocess.check_output(["git", *args]).decode().strip()
                run("init", "-q")
                p = Path("tools/acceptance/pos-ci-impact.py")
                p.parent.mkdir(parents=True)
                p.write_text("# fixture\n")
                run("add", ".")
                run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=disabled-hooks",
                    "commit", "-qm", "fixture")
                rev = run("rev-parse", "HEAD")
                p.unlink()
                report = gate.check("pos", rev, rev)
                self.assertTrue(report["structural_errors"])
                self.assertEqual(report["changed_files"], 0)
                with self.assertRaises(ValueError):
                    gate.check("wacrm", rev, rev)
            finally:
                os.chdir(before)


if __name__ == "__main__":
    unittest.main()
