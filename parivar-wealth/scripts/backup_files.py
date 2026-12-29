"""Used by the nightly GitHub backup: downloads every photo and file from Supabase storage."""
import json, os, pathlib, sys, urllib.parse, urllib.request

url, key, out = os.environ["SUPABASE_URL"].strip().rstrip("/"), os.environ["SUPABASE_SERVICE_KEY"].strip(), pathlib.Path(sys.argv[1])


def call(path, body=None):
    req = urllib.request.Request(url + path, data=None if body is None else json.dumps(body).encode(), headers={"apikey": key, "Authorization": "Bearer " + key, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        return r.read()


def walk(prefix=""):
    offset = 0
    while True:
        page = json.loads(call("/storage/v1/object/list/photos", {"prefix": prefix, "limit": 100, "offset": offset, "sortBy": {"column": "name", "order": "asc"}}))
        for x in page:
            name = f"{prefix}/{x['name']}" if prefix else x["name"]
            if x.get("id"):
                yield name
            else:  # a folder
                yield from walk(name)
        if len(page) < 100:
            return
        offset += 100


out.mkdir(parents=True, exist_ok=True)
n, failed = 0, []
for path in walk():
    try:
        (out / path.replace("/", "__")).write_bytes(call("/storage/v1/object/photos/" + urllib.parse.quote(path)))
        n += 1
    except Exception as e:  # keep going, report at the end
        failed.append(f"{path}: {e}")
print(f"{n} photos and files saved, {len(failed)} failed")
for f in failed:
    print("::warning::" + f)
sys.exit(1 if failed else 0)
