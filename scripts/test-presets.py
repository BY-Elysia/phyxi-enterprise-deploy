#!/usr/bin/env python3
"""No network or GPU: preset metadata, explicit preparation, immutable local image and SGLang/LMDeploy contracts."""
from concurrent.futures import ThreadPoolExecutor
import shutil,importlib.util,json,os,pathlib,socket,subprocess,tempfile,time,urllib.request,urllib.error
ROOT=pathlib.Path(__file__).resolve().parents[1]
def fixture(name):
 spec=importlib.util.spec_from_file_location(name,ROOT/'scripts'/name);module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module
def main():
 contract=fixture('test-api-contract.py')
 with tempfile.TemporaryDirectory(prefix='phyxi-presets-') as td:
  d=pathlib.Path(td);bins=d/'bin';bins.mkdir();model=d/'model';model.mkdir();(model/'config.json').write_text('{}');(model/'model.safetensors').write_bytes(b'fixture')
  docker_fixture=(ROOT/'scripts/fixtures/docker_cli.py').read_text()
  for name,body in [('docker',docker_fixture),('nvidia-smi',docker_fixture),('curl',contract.CURL)]:
   path=bins/name;path.write_text(body);path.chmod(0o755)
  native=bins/'vllm'
  native.write_text("""#!/usr/bin/env python3
import getpass,http.server,json,os,pathlib,sys,subprocess,time
args=sys.argv[1:]
port=int(args[args.index('--port')+1])
name=args[args.index('--served-model-name')+1]
if name=="auto":
 assert os.environ["CUDA_VISIBLE_DEVICES"]=="inherited-visibility"
 assert "CUDA_DEVICE_ORDER" not in os.environ
if name=="fixture":
 assert os.environ["CUDA_VISIBLE_DEVICES"]=="0" and os.environ["CUDA_DEVICE_ORDER"]=="PCI_BUS_ID"
 assert getpass.getuser()=="phyxi-vllm"
 home=pathlib.Path.home()
 assert home==(pathlib.Path(os.environ["PHYXI_STATE_DIR"])/"vllm-home").resolve()
 (home/"cache-test").touch()
 if (home/"fail-test").exists():
  print("fixture: weight shard missing",file=sys.stderr)
  sys.exit(7)
 worker=subprocess.Popen(["sleep","60"])
 (home/"worker-pid").write_text(str(worker.pid))
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  if name=='auto' and self.path=='/metrics':
   state=pathlib.Path(os.environ["PHYXI_STATE_DIR"])
   if (state/'delay-metrics').exists():
    (state/'reading-metrics').touch()
    time.sleep(5)
   self.send_response(200);self.end_headers()
   self.wfile.write(b'vllm:num_requests_running 0')
   return
  assert self.path=='/v1/models'
  served='other-model' if name=='fixture' and (home/'mismatch-test').exists() else name
  self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'data':[{'id':served}]}).encode())
server=http.server.HTTPServer(('127.0.0.1',port),Handler)
if name=="fixture":
 server.timeout=.1
 try:
  while not (home/"finish-test").exists():server.handle_request()
 finally:
  worker.terminate()
  worker.wait()
else:server.serve_forever()
""");native.chmod(0o755)
  with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
  (d/'test-docker.sock').touch()
  env=os.environ.copy();env.update(PHYXI_TEST_PULL_DELAY="4",PHYXI_REAL_CURL=shutil.which('curl'),PHYXI_STATE_DIR=str(d/'state'),PHYXI_PORT=str(port),PHYXI_DOCKER_HOST='unix://'+str(d/'test-docker.sock'),PHYXI_DOCKER_CALLS=str(d/'calls'),PHYXI_BAD_DOWNLOAD=str(d/'bad-download'),PHYXI_FAKE_STATE=str(d/'container'),PATH=str(bins)+os.pathsep+env['PATH'])
  for key in ("PHYXI_HF_ENDPOINT","USER","LOGNAME","USERNAME","LNAME"):
   env.pop(key,None)
  env["CUDA_VISIBLE_DEVICES"]="inherited-visibility"
  env.pop("CUDA_DEVICE_ORDER",None)
  env["HOME"]=str(d/"missing-home")
  proc=subprocess.Popen([str(ROOT/'target/debug/phyxi-console')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);token=''
  def call(path,method='GET',data=None,status=200):
   req=urllib.request.Request(f'http://127.0.0.1:{port}/api'+path,data=json.dumps(data).encode() if data is not None else None,method=method,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
   try:r=urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=10)
   except urllib.error.HTTPError as e:r=e
   body=json.load(r);assert r.status==status,(path,r.status,body);return body
  def put(kind,id,data,rev=0,status=200):return call(f'/catalog/{kind}/{id}','PUT',{'name':id,'revision':rev,'data':data},status)
  def task(action,kind,id,expected='succeeded'):
   id=call(f'/actions/{action}?kind={kind}&id={id}','POST',status=202)['id']
   for _ in range(100):
    job=next(j for j in call('/jobs') if j['id']==id)
    if job['status']!='running':assert job['status']==expected,job;return job
    time.sleep(.05)
   raise AssertionError('timeout')
  def commands():return [json.loads(line)[2:] for line in (d/'calls').read_text().splitlines()]
  try:
   for _ in range(100):
    try:token=(d/'state/token').read_text();presets=call('/presets');break
    except OSError:time.sleep(.05)
   sources=call('/image-sources');assert sources['config']['mode']=='default'
   assert sources['effective_gateway_image']=='m.daocloud.io/docker.io/library/'+sources['default_gateway_image']
   enterprise={'mode':'enterprise','mirror_prefix':'registry.company.example/dockerhub','gateway_image':'nginx:1.28-bookworm'}
   assert call('/image-sources','PUT',enterprise)['effective_gateway_image']=='registry.company.example/dockerhub/library/nginx:1.28-bookworm'
   assert json.loads((d/'state/image-sources.json').read_text())==enterprise
   call('/image-sources','PUT',{**enterprise,'mirror_prefix':'https://bad.example'},status=400)
   call('/image-sources','PUT',sources['config'])
   assert {x['engine'] for x in presets['images']}=={'vllm','sglang','lmdeploy'}
   assert any('GLM' in x['name'] for x in presets['models']) and any('Qwen' in x['name'] for x in presets['models'])
   assert len(presets['models']) >= 20
   assert {m['brand'] for m in presets['models']} == {'Qwen','GLM','DeepSeek'}
   assert not (d/'state/models').exists(), 'browsing the model catalog must not download weights'
   for logo,mime,signature in [('qwen.webp','image/webp',b'RIFF'),('glm.webp','image/webp',b'RIFF'),('deepseek.webp','image/webp',b'RIFF')]:
    response=urllib.request.build_opener(urllib.request.ProxyHandler({})).open(f'http://127.0.0.1:{port}/brands/{logo}')
    assert response.headers['Content-Type']==mime and response.read().startswith(signature)

   remote={'model_name':'Qwen3-0.6B','model_path':'/unused','source':{'repo':'https://huggingface.co/Qwen/Qwen3-0.6B','revision':'main','file':''}}
   saved=put('models','remote',remote)['record'];assert saved['data']['source']['revision']=='1'*40
   assert saved['data']['source']['endpoint']=='https://hf-mirror.com'
   assert not (d/'state/models').exists(),'saving a preset must not download weights'
   assert call('/models/remote/status')['ready'] is False
   remote['source']['repo']='https://127.0.0.1/private';put('models','bad',remote,status=400)
   put('models','local',{'model_name':'fixture','model_path':str(model),'source':None})
   assert call('/models/local/status')['ready']
   vllm=presets['images'][0];put('images','v',{'engine':'vllm','reference':vllm['reference']})
   base=call('/config');runtime={k:base[k] for k in ['engine','max_model_len','max_num_seqs','gpu_memory_utilization','tool_parser','reasoning_parser','verify_tools','verify_images']};put('runtimes','r',runtime)
   dep={'model':'local','image':'v','runtime':'r','gpu_uuids':['GPU-00000000-0000-0000-0000-000000000001'],'port':18000};put('deployments','d',dep)
   (d/'container.missing-image').touch();call('/actions/start?kind=deployments&id=d','POST',status=400)
   assert not any(cmd[0]=='pull' for cmd in commands())
   pulled=task('pull_image','images','v');assert pulled['progress']['layers']=={'abcdef123456':'已就绪'},pulled['progress'];assert 'pending' not in pulled['progress'];assert pulled['progress']['percent'] is None,pulled['progress'];assert pulled['progress']['bytes_ready']==pulled['progress']['bytes_total']==1000000,pulled['progress'];assert 'escape_state' not in pulled['progress'];assert 'expected_bytes' not in pulled['progress']
   assert call('/images/v/status')['available']
   assert commands()[-1]  # inspect executed after pull
   assert any(cmd==['pull','m.daocloud.io/docker.io/'+vllm['reference'].removeprefix('docker.io/')] for cmd in commands())
   started=task('start','deployments','d');assert started['config']['image']=='sha256:'+'b'*64
   task('stop','deployments','d')
   runtime['engine']='sglang';put('runtimes','r',runtime,1)
   call('/actions/start?kind=deployments&id=d','POST',status=400)
   put('images','s',{'engine':'sglang','reference':presets['images'][1]['reference']});dep['image']='s';put('deployments','d',dep,1)
   task('start','deployments','d');task('stop','deployments','d')
   runtime['engine']='lmdeploy';put('runtimes','r',runtime,2)
   put('images','l',{'engine':'lmdeploy','reference':presets['images'][2]['reference']});dep['image']='l';put('deployments','d',dep,2)
   started=task('start','deployments','d');assert started['config']['image']=='sha256:'+'b'*64
   task('stop','deployments','d')
   runs=[cmd for cmd in commands() if cmd[0]=='run'];assert len(runs)==3
   lm=runs[2]
   for flag,value in [('--entrypoint','lmdeploy'),('--backend','pytorch'),('--session-len',str(runtime['max_model_len'])),('--max-batch-size',str(runtime['max_num_seqs'])),('--cache-max-entry-count',str(runtime['gpu_memory_utilization'])),('--max-log-len','0')]:
    assert lm[lm.index(flag)+1]==value,(flag,lm)
   assert 'api_server' in lm and '--max-model-len' not in lm and '--mem-fraction-static' not in lm
   assert 'sglang.launch_server' in runs[1] and '--mem-fraction-static' in runs[1] and '--max-model-len' not in runs[1]
   assert all(cmd[cmd.index('--pull')+1]=='never' and 'HF_HUB_OFFLINE=1' in cmd for cmd in runs)
   assert len([cmd for cmd in commands() if cmd[0]=='pull'])==1,'only explicit preparation may pull'
   # Separate downloads overlap; duplicate resources and unsafe lifecycle mutations do not.
   for key in ['a','b','c','d']:
    put('images','parallel-'+key,{'engine':'vllm','reference':'registry.example/'+key+':test'})
   (d/'container.slow').touch()
   ids=[call('/actions/pull_image?kind=images&id=parallel-'+key,'POST',status=202)['id'] for key in ['a','b','c']]
   put('models','new-model-during-download',saved['data'])
   put('images','new-during-download',{'engine':'vllm','reference':'registry.example/new:test'})
   put('images','parallel-a',{'engine':'vllm','reference':'registry.example/changed:test'},1)
   snapshot=next(j for j in call('/jobs') if j['id']==ids[0])
   assert snapshot['config']['image']=='registry.example/a:test'
   put('images','duplicate-original',{'engine':'vllm','reference':'registry.example/a:test'})
   call('/actions/pull_image?kind=images&id=duplicate-original','POST',status=409)
   call('/actions/pull_image?kind=images&id=parallel-d','POST',status=409)
   call('/actions/stop','POST',status=409)
   call('/actions/cancel','POST',status=409)
   call('/actions/cancel?job_id=missing','POST',status=409)
   call('/actions/cancel?job_id='+ids[0],'POST',status=202)
   for _ in range(200):
    results={j['id']:j['status'] for j in call('/jobs')}
    if all(results[k]!='running' for k in ids):break
    time.sleep(.05)
   assert [results[k] for k in ids]==['cancelled','succeeded','succeeded'],results
   (d/'container.slow').unlink();task('pull_image','images','parallel-a')
   assert str(native) in call('/native-inference')['binaries']
   with socket.socket() as sock:
    sock.bind(('127.0.0.1',0));native_port=sock.getsockname()[1]
   external_process=subprocess.Popen([str(native),'serve','fixture','--port',str(native_port),'--served-model-name','existing'],stderr=subprocess.DEVNULL)
   try:
    for _ in range(100):
     try:
      with socket.create_connection(('127.0.0.1',native_port),.1):break
     except OSError:time.sleep(.03)
    external={**dep,'port':native_port,'model_name':'existing','mode':'external','gpu_uuids':[],'model':'','runtime':'','image':''}
    assert call(f'/native-inference/{native_port}/models')['models']==['existing']
    put('deployments','linked',external)
    for action in ['start','redeploy','stop']:
     call('/actions/'+action+'?kind=deployments&id=linked','POST',status=400)
    call('/catalog/deployments/linked','DELETE')
    assert external_process.poll() is None
   finally:external_process.terminate();external_process.wait(timeout=5)
   if os.geteuid()!=0:
    runtime['engine']='vllm';put('runtimes','native',runtime)
    native_dep={**dep,'mode':'native','native_binary':str(native),'image':'','port':native_port,'runtime':'native'}
    put('deployments','native',native_dep)
    (d/'test-docker.sock').unlink()
    (bins/'docker').write_text('#!/bin/sh\nexit 99\n');(bins/'curl').write_text('#!/bin/sh\nexit 99\n')
    assert call('/status')['state']=='absent'
    (d/'container.busy').write_text(native_dep['gpu_uuids'][0])
    refused=task('start','deployments','native','failed')
    assert 'GPU' in refused['step'] and not (d/'state/native-instance.json').exists()
    (d/'container.busy').unlink()
    (d/'container.used-mib').write_text('512')
    failed_marker=d/'state/vllm-home/fail-test'
    failed_marker.parent.mkdir(exist_ok=True)
    failed_marker.touch()
    failed=task('start','deployments','native','failed')
    assert '7' in failed['step'] and '最后探测' in failed['step']
    assert any('weight shard missing' in event['message'] for event in call('/jobs/'+failed['id']+'/events'))
    failed_marker.unlink()
    task('start','deployments','native')
    assert call(f'/native-inference/{native_port}/models')['models']==['fixture']
    assert call('/deployments/native/comparison')['health']['available']
    mismatch=d/'state/vllm-home/mismatch-test'
    mismatch.touch()
    health=call('/deployments/native/comparison')['health']
    assert not health['available'] and 'other-model' in health['detail']
    mismatch.unlink()
    marker=d/'state/native-instance.json'
    owner=json.loads(marker.read_text())
    with subprocess.Popen(['sleep','60'],start_new_session=True) as foreign:
     try:
      worker=int((d/'state/vllm-home/worker-pid').read_text())
      (d/'container.gpu-pids').write_text(f"{worker} {foreign.pid}")
      stopped=task('stop','deployments','native')
      assert '已识别的实例 GPU 进程均已释放显存' in stopped['step'],stopped
      assert foreign.poll() is None and not marker.exists()
      # A restarted controller cannot establish ownership from a numeric PGID.
      marker.write_text(json.dumps({**owner,'group':foreign.pid}))
      assert call('/status')['state']=='unconfirmed'
      assert '无法停止' in task('stop','deployments','native','failed')['step']
      assert foreign.poll() is None
     finally:foreign.terminate()
    assert call('/status')['state']=='absent'
    task('start','deployments','native')
    finish=d/'state/vllm-home/finish-test'
    try:
     proc.kill()
     proc.wait(timeout=5)
     status=None
     proc=subprocess.Popen([str(ROOT/'target/debug/phyxi-console')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
     for _ in range(100):
      try:status=call('/status');break
      except OSError:time.sleep(.05)
     assert status['state']=='unconfirmed' and status['composition']['id']=='native',status
     assert call(f'/native-inference/{native_port}/models')['models']==['fixture']
    finally:finish.touch()
    for _ in range(60):
     if call('/status')['state']=='absent':break
     time.sleep(.1)
    assert call('/status')['state']=='absent' and not marker.exists()
    calls=d/'unexpected-smi'
    (bins/'nvidia-smi').write_text('#!/bin/sh\ntouch "'+str(calls)+'"\nexit 99\n')
    put('deployments','auto',{**native_dep,'model_name':'auto','gpu_uuids':[]})
    task('start','deployments','auto')
    assert call(f'/native-inference/{native_port}/models')['models']==['auto']
    (d/'state/delay-metrics').touch()
    with ThreadPoolExecutor(max_workers=1) as pool:
     history=pool.submit(call,'/deployments/auto/performance')
     for _ in range(100):
      if (d/'state/reading-metrics').exists():break
      time.sleep(.02)
     assert (d/'state/reading-metrics').exists()
     assert '实例进程组已退出' in task('stop','deployments','auto')['step']
     assert history.result()['error']
    assert not calls.exists() and not marker.exists()
    assert not any(cmd[0]=='run' and 'native' in cmd for cmd in commands())
   print('PASS: native executable discovery, external service ownership and lifecycle fixtures')
   print('PASS: three parallel downloads, duplicate/capacity/lifecycle exclusion, targeted cancellation, unaffected peers and retry')
   print('PASS: backend presets, custom source metadata pinning without downloads, missing readiness, explicit pull, immutable image ID, engine mismatch and SGLang/LMDeploy startup contracts')
  finally:proc.terminate();proc.wait(timeout=10)
if __name__=='__main__':main()
