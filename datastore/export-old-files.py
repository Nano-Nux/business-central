#!/usr/bin/env python3
"""Copy every file out of a backup of the old SeaweedFS data.

Run it on your own computer, not on the VPS. It starts a temporary SeaweedFS
container on BACKUP and writes plain files to OUTPUT, ready for the Nginx file
server's objects folder. Work on a copy: SeaweedFS writes to the folder it opens.

    python3 export-old-files.py BACKUP OUTPUT
"""
import json
import pathlib
import subprocess
import sys
import time
import urllib.parse
import urllib.request

IMAGE = "chrislusf/seaweedfs:4.29"
NAME = "business-central-export"
FILER = "http://127.0.0.1:18888"
SKIP = {"/topics", "/etc"}  # SeaweedFS's own data


def get(path, query="", accept="*/*"):
    request = urllib.request.Request(FILER + urllib.parse.quote(path) + query, headers={"Accept": accept})
    with urllib.request.urlopen(request, timeout=30) as response:
        return response.read()


def entries(folder):
    last = ""
    while True:
        query = "?" + urllib.parse.urlencode({"limit": 500, "lastFileName": last})
        page = json.loads(get(folder.rstrip("/") + "/", query, "application/json"))
        yield from page.get("Entries") or []
        if not page.get("ShouldDisplayLoadMore"):
            return
        last = page["LastFileName"]


def export(folder, output):
    files = size = 0
    for entry in entries(folder):
        path = entry["FullPath"]
        if path in SKIP:
            continue
        if entry["Mode"] & (1 << 31):  # Go's directory bit
            inner = export(path, output)
            files, size = files + inner[0], size + inner[1]
            continue
        content = get(path)
        if len(content) != entry["FileSize"]:
            sys.exit(f"{path}: read {len(content)} bytes, expected {entry['FileSize']}")
        target = (output / path.lstrip("/")).resolve()
        if output not in target.parents:
            sys.exit(f"{path}: unsafe path")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        files, size = files + 1, size + len(content)
    return files, size


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    backup, output = (pathlib.Path(value).resolve() for value in sys.argv[1:])
    if not (backup / "volume").is_dir():
        sys.exit(f"{backup} does not contain SeaweedFS data (no volume folder)")
    output.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["docker", "run", "-d", "--rm", "--name", NAME, "--hostname", "seaweedfs",
         "-p", "127.0.0.1:18888:8888", "-v", f"{backup}:/data", IMAGE, "server",
         "-ip=seaweedfs", "-ip.bind=0.0.0.0", "-dir=/data/volume", "-master.dir=/data/master",
         "-master.peers=none", "-master.telemetry=false", "-volume.max=8", "-volume.port=8080",
         "-volume.index=leveldb", "-volume.dir.idx=/data/index", "-filer=true", "-filer.port=8888"],
        check=True, stdout=subprocess.DEVNULL)
    try:
        for attempt in range(30):
            time.sleep(2)
            try:
                get("/", accept="application/json")
                break
            except OSError:
                if attempt == 29:
                    sys.exit(f"SeaweedFS did not start; see: docker logs {NAME}")
        time.sleep(5)  # The volumes register shortly after the filer answers.
        files, size = export("/", output)
        print(f"Exported {files} files, {size / 1e6:.1f} MB, to {output}")
    finally:
        subprocess.run(["docker", "stop", NAME], stdout=subprocess.DEVNULL, check=False)


main()
