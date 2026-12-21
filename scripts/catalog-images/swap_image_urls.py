"""Reversible swap of catalog_items.image_url to the dark-card (transparent) photos.

The background-removed photos are uploaded to the catalog-images bucket under
new random-UUID filenames (never the SKU or supplier). The original photos are
left in the bucket untouched, so every change here can be undone.

mapping.json (next to this script) holds, per item:
  {"id": ..., "sku": ..., "original_url": ..., "dark_url": ...}

Usage (needs the Supabase secret key, sent as the `apikey` header):
  SUPABASE_URL=https://<project>.supabase.co SUPABASE_SECRET_KEY=... \
    python swap_image_urls.py apply   [--dry-run]   # original_url -> dark_url
    python swap_image_urls.py revert  [--dry-run]   # dark_url -> original_url

A row is only changed if its current image_url is the expected "from" value,
so a photo changed by hand since the mapping was made is never overwritten.
"""
import json
import os
import sys
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))


def request(method, url, key, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("apikey", key)
    req.add_header("Content-Type", "application/json")
    req.add_header("Prefer", "return=representation")
    with urllib.request.urlopen(req) as resp:
        return json.loads(resp.read() or "null")


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in ("apply", "revert"):
        sys.exit(__doc__)
    direction = sys.argv[1]
    dry_run = "--dry-run" in sys.argv
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SECRET_KEY"]
    src, dst = ("original_url", "dark_url") if direction == "apply" else ("dark_url", "original_url")

    mapping = json.load(open(os.path.join(HERE, "mapping.json")))
    changed = skipped = 0
    for row in mapping:
        current = request("GET", f"{base}/rest/v1/catalog_items?select=image_url&id=eq.{row['id']}", key)
        if not current or current[0]["image_url"] != row[src]:
            print(f"skip {row['sku']}: image_url is not the expected {src}")
            skipped += 1
            continue
        if not dry_run:
            updated = request(
                "PATCH",
                f"{base}/rest/v1/catalog_items?id=eq.{row['id']}&image_url=eq.{row[src]}",
                key,
                {"image_url": row[dst]},
            )
            if len(updated) != 1:
                print(f"skip {row['sku']}: update matched {len(updated)} rows")
                skipped += 1
                continue
        changed += 1
    print(f"{direction}{' (dry run)' if dry_run else ''}: {changed} changed, {skipped} skipped")


if __name__ == "__main__":
    main()
