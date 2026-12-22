"""Optional local benchmark, Python with tiktoken. No prompts or uploads."""
import json
import sys
from statistics import median
import tiktoken

enc = tiktoken.get_encoding("o200k_base")
sizes = {}
for line in sys.stdin:
    key, value = json.loads(line)
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    sizes.setdefault(key, []).append(len(enc.encode(text)))
for key, values in sizes.items():
    print(key, len(values), "median", median(values), "max", max(values))
assert sizes["tools"][0] <= 300
assert all(max(v) <= 600 for k, v in sizes.items() if k.endswith("/first"))
