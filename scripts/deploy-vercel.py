#!/usr/bin/env python3
"""Deploy AliasPad frontend/dist to Vercel via connector file-upload.

The connector CLI passes arguments as a single argv string (128KB per-arg
limit), so files >90KB are gzipped, split into 90KB chunks, uploaded, and
reassembled by a build step on Vercel (reassemble.mjs, sha256-verified).
Resumable: uploaded chunk SHAs are cached in /tmp/aliaspad-vercel-uploads.json.
"""
import base64, gzip, hashlib, json, pathlib, shutil, subprocess, sys, time

ROOT = pathlib.Path("/home/hatch/workspace/aliaspad")
DIST = ROOT / "frontend/dist"
STAGE = pathlib.Path("/tmp/aliaspad-vercel-stage")
STATE = pathlib.Path("/tmp/aliaspad-vercel-uploads.json")
TEAM = "team_pnrEWqjYmJrTIBQbwMWSwvGD"
CHUNK = 90_000

def call(name, args):
    r = subprocess.run(["/opt/hatch/bin/vercel", "call-tool", "--name", name,
                        "--arguments-json", json.dumps(args)],
                       capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"{name} failed: {r.stdout[:500]} {r.stderr[:500]}")
    outer = json.loads(r.stdout)
    text = outer["content"][0]["text"]
    return json.loads(text).get("result", json.loads(text))

# ---- stage ----
if STAGE.exists(): shutil.rmtree(STAGE)
(STAGE / "dist").mkdir(parents=True)
manifest = []
for src in sorted(DIST.rglob("*")):
    if not src.is_file(): continue
    rel = src.relative_to(DIST).as_posix()
    data = src.read_bytes()
    if len(data) <= CHUNK:
        dst = STAGE / "dist" / rel; dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
    else:
        gz = gzip.compress(data, compresslevel=6)
        chunks = []
        for i in range(0, len(gz), CHUNK):
            cname = f"chunks/{rel.replace('/', '__')}.{i//CHUNK:03d}.gzpart"
            dst = STAGE / cname; dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(gz[i:i+CHUNK]); chunks.append(cname)
        manifest.append({"target": rel, "chunks": chunks,
                         "sha256": hashlib.sha256(data).hexdigest(), "size": len(data)})
        print(f"chunked {rel}: {len(data)} -> gz {len(gz)} in {len(chunks)} chunks")
(STAGE / "chunks-manifest.json").write_text(json.dumps(manifest))
(STAGE / "reassemble.mjs").write_text("""
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { gunzipSync } from 'zlib';
import { createHash } from 'crypto';
import { dirname, join } from 'path';
const manifest = JSON.parse(readFileSync('chunks-manifest.json', 'utf8'));
for (const m of manifest) {
  const gz = Buffer.concat(m.chunks.map(c => readFileSync(c)));
  const data = gunzipSync(gz);
  const sha = createHash('sha256').update(data).digest('hex');
  if (sha !== m.sha256 || data.length !== m.size) throw new Error('reassemble mismatch ' + m.target);
  mkdirSync(dirname(join('dist', m.target)), { recursive: true });
  writeFileSync(join('dist', m.target), data);
  console.log('reassembled', m.target, data.length);
}
console.log('all chunks reassembled + sha256 verified');
""")
files = sorted(p for p in STAGE.rglob("*") if p.is_file())
print(f"{len(files)} files to upload, {sum(p.stat().st_size for p in files)} bytes")

# ---- upload (resumable) ----
done = json.loads(STATE.read_text()) if STATE.exists() else {}
refs = []
for i, p in enumerate(files):
    rel = p.relative_to(STAGE).as_posix()
    data = p.read_bytes(); sha1 = hashlib.sha1(data).hexdigest()
    if done.get(rel) != sha1:
        call("upload_file", {"teamId": TEAM, "contentLength": len(data),
                             "xVercelDigest": sha1,
                             "requestBody": base64.b64encode(data).decode()})
        done[rel] = sha1; STATE.write_text(json.dumps(done))
    refs.append({"file": rel, "sha": sha1, "size": len(data)})
    if i % 25 == 0 or i == len(files) - 1: print(f"uploaded {i+1}/{len(files)}")

# ---- project + deployment ----
try:
    proj = call("get_project", {"idOrName": "aliaspad", "teamId": TEAM})
    print("project exists", proj.get("id") or proj)
except Exception as e:
    print("creating project:", str(e)[:200])
    proj = call("create_project", {"teamId": TEAM, "requestBody": {
        "name": "aliaspad", "framework": None,
        "buildCommand": "node reassemble.mjs", "outputDirectory": "dist"}})
    print("project created", json.dumps(proj)[:500])

dep = call("create_deployment", {"teamId": TEAM, "forceNew": "1", "requestBody": {
    "name": "aliaspad", "project": "aliaspad", "target": "production",
    "files": refs,
    "projectSettings": {"framework": None, "buildCommand": "node reassemble.mjs",
                        "outputDirectory": "dist", "installCommand": "echo no-install"},
    "meta": {"aliaspad": "bsc-testnet-demo-2026-12-30"}}})
print("deployment:", json.dumps(dep)[:1500])
dep_id = (dep.get("deployment") or dep).get("id")
pathlib.Path("/tmp/aliaspad-vercel-deployment.json").write_text(json.dumps(dep))
for _ in range(60):
    time.sleep(10)
    d = call("get_deployment", {"idOrUrl": dep_id, "teamId": TEAM})
    dd = d.get("deployment") or d
    state = dd.get("readyState") or dd.get("state") or dd.get("status")
    print("state", state, dd.get("url"), dd.get("alias"))
    if state in ("READY", "ERROR", "CANCELED"):
        pathlib.Path("/tmp/aliaspad-vercel-deployment.json").write_text(json.dumps(d))
        print(json.dumps(d)[:2000]); break
