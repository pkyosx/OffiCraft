"""Screenshots of the pages a member made, with the Playwright that e2e_test already pins."""

from pathlib import Path
import subprocess

E2E_TEST = Path(__file__).resolve().parents[3]


def shoot(pages):
    """pages: (html file, png file to write) pairs."""
    command = ["node", str(Path(__file__).with_name("screenshots.js")), *(str(path) for pair in pages for path in pair)]
    try:
        result = subprocess.run(command, capture_output=True, text=True)
    except FileNotFoundError:
        raise RuntimeError("the pages of q71-mockup need screenshots, and node is not installed") from None
    if result.returncode:
        raise RuntimeError(
            f"no screenshots of the q71-mockup pages. In {E2E_TEST} run `npm ci` and `npx playwright install chromium`. "
            f"Playwright said: {result.stderr.strip()[:600]}"
        )
