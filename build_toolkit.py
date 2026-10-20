"""Build the downloadable toolkit from the current source files."""
from pathlib import Path
import zipfile

ROOT = Path(__file__).resolve().parent
FILES = (
    "chrome-extension/manifest.json", "chrome-extension/popup.html",
    "chrome-extension/popup.css", "chrome-extension/popup.js",
    "chrome-extension/collector.js", "analyze_export.py",
    "requirements-extension.txt", "EXTENSION-START-HERE.md",
    "Start Analyzer.cmd", ".streamlit/config.toml",
)


def build():
    target = ROOT / "messi-comment-toolkit.zip"
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in FILES:
            data = (ROOT / name).read_bytes()
            if name.endswith(".cmd"):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            info = zipfile.ZipInfo("messi-comment-toolkit/" + name, (2026, 10, 20, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data)
    with zipfile.ZipFile(target) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == len(FILES)
    print(f"Built {target.name}: {target.stat().st_size:,} bytes, {len(FILES)} files")
    return target


if __name__ == "__main__":
    build()
