# Summarize a failed GitHub Actions job from the local runner directory.
# Reads Maven/checkstyle/surefire and frontend JUnit reports, not Runner.Worker JSON.
# If a later job of the same plan succeeded, keep the earlier Failed result so
# reports are written before cleanup and not erased by that success.
import os
import re
import sys
import xml.etree.ElementTree as ET

PLAN_RE = re.compile(r"for plan ([0-9a-fA-F-]+) job ")
DONE_RE = re.compile(r"Job (.+?) completed with result: (\w+)")

SKIP_DIRS = {
    ".git",
    "node_modules",
    ".next",
    ".next-two",
    "coverage",
    "dist",
    "playwright-report",
    "test-classes",
    "classes",
}
BLOCK_TS = re.compile(r"^\ufeff?\d{4}-\d{2}-\d{2}T[\d:.]+Z ")
DEBUG_LINE = re.compile(r"##\[debug\]")
NOISE = re.compile(
    r"INFO (ExtensionManager|ActionCommandManager|JobServerQueue|StepsRunner|"
    r"ExecutionContext|BrokerServer|CreateArtifactsFileCommand|GitHubActionsService)|"
    r"DistributedTask\.|"
    r'"lit"\s*:\s*"error"|'
    r'"errorMessages"|'
    r"Register action command|"
    r"Starting upload of step log|"
    r"No need for updating job result|"
    r"Current state: job state|"
    r"Update job result with current step|"
    r"Processing step: DisplayName=|"
    r"##\[error\]Process completed with exit code|"
    r"Surefire is going to kill self fork JVM|"
    r"^\[INFO\] (Tests run:|Running |-+$)",
    re.I,
)
SIGNAL = re.compile(
    r"^\[ERROR\]|"
    r"BUILD FAILURE|"
    r"There are \d+ errors reported by Checkstyle|"
    r"UnusedImports|AvoidStarImport|RedundantImport|"
    r"<<< FAILURE!|<<< ERROR!|"
    r"Failed to execute goal|"
    r"##\[error\]|"
    r"error TS\d+|"
    r"ELIFECYCLE|"
    r"npm ERR!|"
    r"^FAIL |"
    r"^FAIL\s|"
    r"AssertionError|"
    r"TypeError:|"
    r"SyntaxError:|"
    r"Error: |"
    r"✖ |"
    r"not ok \d",
    re.I,
)
MAX_LINES = 220
MAX_WIDTH = 400
REDACT = re.compile(r"(?i)(token|password|authorization|secret|api[_-]?key)[\"'\s:=]+[^\s\"']+")


def shorten(path):
    text = str(path or "").replace("\\", "/")
    lower = text.lower()
    for marker in ("/surefire-reports/", "/src/"):
        idx = lower.find(marker)
        if idx >= 0:
            return text[idx + 1 :]
    name = os.path.basename(text)
    return name or text[-180:]


def surefire_stem(path):
    name = os.path.basename(path)
    name = re.sub(r"(?i)^TEST-", "", name)
    return os.path.splitext(name)[0].lower()


def read_text(path, limit=2_000_000):
    try:
        with open(path, "rb") as fh:
            fh.seek(0, 2)
            size = fh.tell()
            fh.seek(max(0, size - limit))
            raw = fh.read()
    except OSError:
        return ""
    if raw.startswith(b"\x1f\x8b"):
        import gzip

        try:
            raw = gzip.decompress(raw)
        except OSError:
            return ""
    return raw.decode("utf-8", errors="replace")


def walk_files(root):
    found = {"checkstyle": [], "surefire": [], "junit": [], "blocks": []}
    diag_blocks = os.path.join(root, "_diag", "blocks")
    if os.path.isdir(diag_blocks):
        for name in os.listdir(diag_blocks):
            path = os.path.join(diag_blocks, name)
            if os.path.isfile(path):
                found["blocks"].append(path)
        found["blocks"].sort(key=lambda p: os.path.getmtime(p), reverse=True)
    work = os.path.join(root, "_work")
    if not os.path.isdir(work):
        return found
    for dirpath, dirnames, filenames in os.walk(work):
        dirnames[:] = [name for name in dirnames if name not in SKIP_DIRS]
        base = os.path.basename(dirpath)
        for name in filenames:
            path = os.path.join(dirpath, name)
            lower = name.lower()
            if lower == "checkstyle-result.xml":
                found["checkstyle"].append(path)
            elif base == "surefire-reports" and lower.endswith((".txt", ".xml")):
                found["surefire"].append(path)
            elif lower.endswith(".xml") and (
                lower.startswith("test-")
                or lower in ("junit.xml", "test-results.xml")
                or base in ("test-results", "junit", "surefire-reports")
            ):
                found["junit"].append(path)
    return found


def parse_checkstyle(path):
    lines = []
    try:
        tree = ET.parse(path)
    except (ET.ParseError, OSError):
        return lines
    for file_el in tree.getroot().findall("file"):
        src = shorten(file_el.get("name") or "")
        for err in file_el.findall("error"):
            if (err.get("severity") or "").lower() != "error":
                continue
            loc = err.get("line") or "0"
            col = err.get("column") or "0"
            msg = (err.get("message") or "").strip()
            lines.append(f"{src}:{loc}:{col}: {msg}")
    return lines


def parse_surefire_txt(path):
    text = read_text(path, 400_000)
    if "<<< FAILURE!" not in text and "<<< ERROR!" not in text:
        return []
    kept = [f"-- {shorten(path)} --"]
    take = False
    for line in text.splitlines():
        if "<<< FAILURE!" in line or "<<< ERROR!" in line:
            take = True
        if take:
            kept.append(line[:MAX_WIDTH])
        if take and line.startswith("Test set:"):
            take = False
        if len(kept) >= 80:
            break
    return kept


def parse_junit(path):
    try:
        tree = ET.parse(path)
    except (ET.ParseError, OSError):
        return []
    lines = []
    for case in tree.iter("testcase"):
        fail = case.find("failure")
        err = case.find("error")
        node = fail if fail is not None else err
        if node is None:
            continue
        name = ".".join(part for part in (case.get("classname"), case.get("name")) if part)
        msg = (node.get("message") or "").strip() or (node.text or "").strip().splitlines()[:1]
        if isinstance(msg, list):
            msg = msg[0] if msg else ""
        lines.append(f"{name}: {msg}"[:MAX_WIDTH])
        body = (node.text or "").strip()
        if body:
            for extra in body.splitlines()[:8]:
                lines.append(extra[:MAX_WIDTH])
        if len(lines) >= 80:
            break
    return lines


def parse_blocks(paths):
    kept = []
    seen = set()
    for path in paths[:12]:
        text = read_text(path)
        if not text:
            continue
        lines = text.splitlines()
        for i, raw in enumerate(lines):
            line = BLOCK_TS.sub("", raw)
            if DEBUG_LINE.search(line) or NOISE.search(line):
                continue
            if not SIGNAL.search(line):
                continue
            for j in range(max(0, i - 1), min(len(lines), i + 3)):
                piece = BLOCK_TS.sub("", lines[j])[:MAX_WIDTH]
                if not piece or piece in seen or DEBUG_LINE.search(piece) or NOISE.search(piece):
                    continue
                seen.add(piece)
                kept.append(piece)
            if len(kept) >= MAX_LINES:
                return kept
    return kept


def fallback_block_tail(paths):
    for path in paths[:4]:
        lines = [
            BLOCK_TS.sub("", line)[:MAX_WIDTH]
            for line in read_text(path).splitlines()
            if line.strip()
            and not DEBUG_LINE.search(line)
            and not NOISE.search(line)
        ]
        useful = [line for line in lines if SIGNAL.search(line) or line.startswith("[ERROR]")]
        if useful:
            return useful[-80:]
        if lines:
            return lines[-40:]
    return []


def latest_runner_log(root):
    diag = os.path.join(root, "_diag")
    if not os.path.isdir(diag):
        return ""
    logs = []
    try:
        names = os.listdir(diag)
    except OSError:
        return ""
    for name in names:
        if name.startswith("Runner_") and name.endswith(".log"):
            path = os.path.join(diag, name)
            if os.path.isfile(path):
                logs.append(path)
    if not logs:
        return ""
    logs.sort(key=lambda path: os.path.getmtime(path), reverse=True)
    return logs[0]


def plan_outcome(root):
    path = latest_runner_log(root)
    if not path:
        return "Unknown", ""
    current_plan = ""
    last_result, last_job, last_plan = "Unknown", "", ""
    failed_by_plan = {}
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            for line in fh:
                plan = PLAN_RE.search(line)
                if plan:
                    current_plan = plan.group(1)
                done = DONE_RE.search(line)
                if not done:
                    continue
                last_job = done.group(1).strip()
                last_result = done.group(2)
                if last_result == "Cancelled":
                    last_result = "Canceled"
                last_plan = current_plan
                if last_result == "Failed" and current_plan:
                    failed_by_plan[current_plan] = last_job
    except OSError:
        return "Unknown", ""
    if last_plan and last_plan in failed_by_plan and last_result != "Failed":
        return "Failed", failed_by_plan[last_plan]
    return last_result, last_job


def collect_tests(files):
    tests = []
    txt_stems = set()
    surefire = files["surefire"]
    for path in surefire:
        if not path.lower().endswith(".txt"):
            continue
        chunk = parse_surefire_txt(path)
        if not chunk:
            continue
        tests.extend(chunk)
        txt_stems.add(surefire_stem(path))
    for path in surefire:
        if not path.lower().endswith(".xml"):
            continue
        if surefire_stem(path) in txt_stems:
            continue
        tests.extend(parse_junit(path))
    surefire_set = set(surefire)
    for path in files["junit"]:
        if path in surefire_set:
            continue
        tests.extend(parse_junit(path))
    return tests


def summarize(root):
    files = walk_files(root)
    sections = []
    checkstyle = []
    for path in files["checkstyle"]:
        checkstyle.extend(parse_checkstyle(path))
    if checkstyle:
        sections.append(["=== Checkstyle ===", *checkstyle])
    tests = collect_tests(files)
    if tests:
        sections.append(["=== Tests ===", *tests])
    # Step logs are huge Maven noise. Use them only when reports did not explain the failure.
    if not sections:
        log_lines = parse_blocks(files["blocks"])
        if not log_lines:
            log_lines = fallback_block_tail(files["blocks"])
        if log_lines:
            sections.append(["=== Log ===", *log_lines])
    if not sections:
        return (
            "Не удалось найти причину в checkstyle/surefire/junit. "
            "Откройте GitHub Actions — диагностический лог runner сюда больше не пишется.\n"
        )
    out = []
    for block in sections:
        out.extend(block)
        out.append("")
    text = "\n".join(out[:MAX_LINES]).rstrip() + "\n"
    return REDACT.sub(r"\1=***", text)


def main():
    root = sys.argv[1] if len(sys.argv) > 1 else ""
    if not root or not os.path.isdir(root):
        return
    result, job = plan_outcome(root)
    sys.stdout.write("result:%s\njob:%s\n---\n" % (result, job))
    if result == "Failed":
        sys.stdout.write(summarize(root))


if __name__ == "__main__":
    main()
