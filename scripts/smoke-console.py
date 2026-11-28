#!/usr/bin/env python3
"""HTTP/process integration test with isolated fake Docker/GPU commands; never runs real containers."""
import json, os, pathlib, socket, sqlite3, subprocess, tempfile, time, urllib.request, urllib.error
ROOT=pathlib.Path(__file__).resolve().parents[1]
BINARY=ROOT/'target/debug/phyxi-console'
def main():
 assert BINARY.exists(),'Run cargo build --workspace first'
 with tempfile.TemporaryDirectory(prefix='phyxi-smoke-') as td:
  d=pathlib.Path(td);bins=d/'bin';bins.mkdir();model=d/'model';model.mkdir();(model/'config.json').write_text('{}');(model/'model.safetensors').write_bytes(b'fixture')
  for name in ['docker','nvidia-smi']:
   f=bins/name;f.write_bytes((ROOT/'scripts/fixtures/docker_cli.py').read_bytes());f.chmod(0o755)
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  (d/'test-docker.sock').touch()
  env=os.environ.copy();env.update(PHYXI_ENABLE_HOST_SETUP='0',PHYXI_STATE_DIR=str(d/'state'),PHYXI_PORT=str(port),PHYXI_FAKE_STATE=str(d/'container'),PHYXI_DOCKER_HOST='unix://'+str(d/'test-docker.sock'),PATH=str(bins)+os.pathsep+env['PATH'])
  proc=None;token=''
  def boot():
   nonlocal proc,token
   proc=subprocess.Popen([str(BINARY)],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
   for _ in range(100):
    try:
     token=(d/'state/token').read_text();call('/api/config');return
    except (OSError,urllib.error.URLError):time.sleep(.05)
   raise AssertionError('server did not start')
  def call(path,method='GET',body=None,auth=True,expected=200):
   headers={'Content-Type':'application/json'}
   if auth:headers['Authorization']='Bearer '+token
   request=urllib.request.Request(f'http://127.0.0.1:{port}'+path,data=json.dumps(body).encode() if body is not None else None,headers=headers,method=method)
   try:r=urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request,timeout=5)
   except urllib.error.HTTPError as e:r=e
   assert r.status==expected,(path,r.status,r.read().decode())
   raw=r.read().decode();return json.loads(raw) if path.startswith('/api') else raw
  def wait(id):
   for _ in range(100):
    job=next(j for j in call('/api/jobs') if j['id']==id)
    if job['status']!='running':return job
    time.sleep(.05)
   raise AssertionError('job timeout')
  def shutdown():
   nonlocal proc
   if proc:proc.terminate();proc.wait(timeout=5);proc=None
  try:
   boot();assert 'PhySpace' in call('/',auth=False)
   call('/api/config',auth=False,expected=401);call('/api/actions/start','POST',auth=False,expected=401)
   assert len(call('/api/gpus'))==1
   call('/api/environment',auth=False,expected=401)
   assert len(call('/api/environment')['checks'])==6
   bad_gateway=call('/api/gateway')['config'];bad_gateway['domain']='evil;return 200';call('/api/gateway','PUT',bad_gateway,expected=400)
   denied=call('/api/actions/prepare','POST',expected=202)['id'];assert wait(denied)['status']=='failed'
   assert call('/api/reports')['releases'] is None
   cfg=call('/api/config');call('/api/config','PUT',cfg,expected=400)
   cfg.update(model_path=str(model),image='vllm/vllm-openai@sha256:'+'a'*64,gpu_uuids=['GPU-00000000-0000-0000-0000-000000000001'])
   cfg['vllm']={'parameters':{'dtype':'bfloat16','enable-prefix-caching':False,'max-num-batched-tokens':8192,'limit-mm-per-prompt':{'image':2}},'extra':{'block-size':16}}
   call('/api/config','PUT',cfg)
   # Display-service memory on the selected card and compute on a different UUID are allowed.
   (d/'container.used-mib').write_text('512')
   (d/'container.busy').write_text('GPU-00000000-0000-0000-0000-000000000002')
   id=call('/api/actions/start','POST',expected=202)['id'];job=wait(id);assert job['status']=='succeeded',job
   assert job['config']['vllm']==cfg['vllm']
   assert call('/api/status')['state']=='running'
   submitted=next(r for r in call('/api/audit') if r['job_id']==id)
   assert submitted['status']==202 and submitted['action'].endswith('/actions/start')
   assert call('/api/jobs/'+id)['status']=='succeeded'
   call('/api/jobs/nonexistent',expected=404)
   events=call('/api/jobs/'+id+'/events');assert events and call('/api/jobs/'+id+'/events?after='+str(events[-1]['seq']))==[]
   assert 'stderr' in call('/api/logs')['text']
   cfg['max_model_len']=4096;call('/api/config','PUT',cfg);assert call('/api/jobs')[0]['config']['max_model_len']==8192
   second=call('/api/actions/start','POST',expected=202)['id'];assert wait(second)['status']=='failed'
   stop=call('/api/actions/stop','POST',expected=202)['id'];assert wait(stop)['status']=='succeeded';assert call('/api/status')['state']=='absent'
   # A foreign container is never stopped or deleted.
   foreign={'Config':{'Labels':{'io.phyxi.console.owner':'someone-else'}},'State':{'Running':True}}
   (d/'container').write_text(json.dumps(foreign));id=call('/api/actions/stop','POST',expected=202)['id'];assert wait(id)['status']=='failed';assert json.loads((d/'container').read_text())==foreign
   (d/'container').unlink()
   # Busy cards refuse launch without disturbing external workloads.
   (d/'container.used-mib').write_text('8')
   (d/'container.busy').write_text(cfg['gpu_uuids'][0])
   busy=wait(call('/api/actions/start','POST',expected=202)['id'])
   assert busy['status']=='failed' and cfg['gpu_uuids'][0] in busy['step'] and '计算进程' in busy['step'],busy
   assert not (d/'container').exists()
   (d/'container.busy').unlink()
   # Cancellation during image preparation takes effect before container creation.
   (d/'container.slow').touch();cancelled=call('/api/actions/start','POST',expected=202)['id'];call('/api/actions/cancel','POST',expected=202);assert wait(cancelled)['status']=='cancelled';assert not (d/'container').exists()
   id=cancelled
   shutdown()
   with sqlite3.connect(d/'state/state.db') as db:db.execute("UPDATE jobs SET status='running' WHERE id=?",(id,))
   boot();assert call('/api/jobs')[0]['status']=='interrupted';assert call('/api/config')['max_model_len']==4096
   # A second server cannot recover/modify the live state database.
   other=subprocess.run([str(BINARY)],env=env,capture_output=True,timeout=5);assert other.returncode!=0
   print('PASS: authentication, configuration, GPU inventory, deployment, health, logs, snapshots, stop, foreign ownership, busy GPU, cancellation, restart recovery, single-writer lock')
  finally:shutdown()
if __name__=='__main__':main()
