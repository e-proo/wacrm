"""Read-only checks on committed Git objects. No network, hooks or application commands."""
import argparse
import json
import re
import subprocess
import sys
from pathlib import PurePosixPath

SKILLS = (
    "principal-software-engineer", "backend-api-engineering",
    "database-integrity-performance", "application-security-review",
    "reliability-and-debugging", "product-ux-architect", "engineering-quality-gate",
)
ROOT = ".agents/skills/"


def git(*args):
    return subprocess.check_output(["git", "--no-replace-objects", *args],
                                   stderr=subprocess.PIPE)


def revision(value):
    if not re.fullmatch(r"[0-9a-f]{40}|[0-9a-f]{64}", value):
        raise ValueError("expected a full lowercase commit SHA")
    if git("cat-file", "-t", value).strip() != b"commit":
        raise ValueError("expected a commit")
    return value


def manifest(head):
    result = {}
    for line in git("ls-tree", "-rz", head).split(b"\0"):
        if line:
            meta, path = line.split(b"\t", 1)
            result[path.decode()] = meta.split()
    return result


def structural(files, read):
    errors = []

    def document(path):
        if path not in files or files[path][0] != b"100644":
            errors.append("missing or non-regular file: " + path)
            return ""
        value = read(files[path][2])
        if not value.strip():
            errors.append("empty file: " + path)
        return value

    guide = document("AGENTS.md")
    for skill in SKILLS:
        directory = ROOT + skill + "/"
        path = directory + "SKILL.md"
        content = document(path)
        header = content.split("---\n", 2)
        if (len(header) != 3 or header[0] or
                ("name: " + skill) not in header[1].splitlines() or
                not re.search(r"^description: +\S", header[1], re.M) or not header[2].strip()):
            errors.append("invalid skill header or empty body: " + path)
        if skill in {"principal-software-engineer", "engineering-quality-gate",
                     "product-ux-architect"} and "(" + path + ")" not in guide:
            errors.append("missing AGENTS.md link: " + skill)
        for target in re.findall(r"\]\(((?:references|scripts)/[^)]+)\)", content):
            if ".." in PurePosixPath(target).parts or directory + target not in files:
                errors.append("unresolved link in " + path + ": " + target)
    for part in ("scripts/gate.py", "scripts/test_gate.py", "references/project-checks.md"):
        document(ROOT + "engineering-quality-gate/" + part)
    return errors


def assess(project, old, new):
    changed = sorted(p for p in old.keys() | new.keys() if old.get(p) != new.get(p))
    errors, reviews = [], {"diff and caller review"}
    for path in changed:
        lower = path.lower()
        if project == "wacrm" and path.startswith("supabase/migrations/") and lower.endswith(".sql"):
            if path in old:
                errors.append("historical migration changed or removed: " + path)
            reviews.add("migration validator, disposable replay and upgrade")
        if lower.startswith((".agents/", "docs/")) or lower.endswith(".md"):
            reviews.add("instructions, references and tool tests")
            continue
        if re.search(r"auth|policy|permission|grant|session|filter|/api/|controller|tenant|supabase", lower):
            reviews.add("authorized and denied requests, object scope and zero denied effects")
        if re.search(r"database|migration|sql$|models/|supabase|payment|collect|receiv|sales|ledger|cash|inventory", lower):
            reviews.add("transaction rollback, concurrency and data reconciliation")
        if re.search(r"worker|broadcast|campaign|task|webhook|outbound|scheduler|queue|dispatch", lower):
            reviews.add("duplicate, lost response, approval and recovery with mock transport")
        if re.search(r"\.(?:tsx|jsx|css|scss|js)$|views/|language/|messages/|print", lower):
            reviews.add("desktop, phone, RTL and error recovery")
        if re.search(r"deploy|install|backup|update|release|\.ps1$|\.github/workflows/", lower):
            reviews.add("delivery boundaries and recovery where applicable")
        reviews.add("existing CI plus affected suites, inspect unknown paths manually")
    return changed, reviews, errors


def check(project, base, head):
    old, new = manifest(revision(base)), manifest(revision(head))
    marker = "supabase/ci/check-migration-filenames.sh" if project == "wacrm" else "tools/acceptance/pos-ci-impact.py"
    if marker not in new:
        raise ValueError("project marker not found")
    changed, reviews, errors = assess(project, old, new)
    errors.extend(structural(new, lambda sha: git("cat-file", "blob", sha.decode()).decode()))
    return dict(project=project, base=base, head=head, changed_files=len(changed),
                review_prompts=sorted(reviews), structural_errors=errors,
                scope="committed changes only; no application tests or release authorization")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", choices=("wacrm", "pos"), required=True)
    parser.add_argument("--base", required=True)
    args = parser.parse_args()
    try:
        head = git("rev-parse", "--verify", "HEAD").decode().strip()
        result = check(args.project, args.base, head)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print("Incomplete evidence: check repository, project and commit history.",
              type(exc).__name__, file=sys.stderr)
        return 2
    print(json.dumps(result, indent=2, ensure_ascii=True))
    return 1 if result["structural_errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
