#!/usr/bin/env python3
"""Integration: independent profiles, immutable snapshots, ownership, CRUD and client export.
Uses an isolated protocol fixture by default; explicit --llama/--model/--nginx runs real CPU inference.
"""
import concurrent.futures, threading, ssl
import argparse, shutil, json, os, pathlib, socket, subprocess, tempfile, time, urllib.request, urllib.error
ROOT=pathlib.Path(__file__).resolve().parents[1]
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def main():
 p=argparse.ArgumentParser();p.add_argument('--llama',type=pathlib.Path);p.add_argument('--model',type=pathlib.Path);p.add_argument('--nginx',type=pathlib.Path);args=p.parse_args()
 if args.llama or args.model:assert args.llama and args.model and args.nginx and args.model.stat().st_size<200*1024**2
 with tempfile.TemporaryDirectory(prefix='phyxi-composition-') as tmp:
  d=pathlib.Path(tmp);model=args.model or d/'model.gguf'
  if not args.model:model.write_bytes(b'test')
  llama=args.llama or d/'llama-server'
  if not args.llama:
   shutil.copyfile(ROOT/'scripts/fixtures/llama_server.py',llama)
   llama.chmod(0o755)
  docker=d/'docker';docker.write_text("#!/usr/bin/env python3\nimport json,sys\nif 'image' in sys.argv and 'inspect' in sys.argv:print(json.dumps({'Id':'sha256:'+'b'*64,'Architecture':'amd64','Size':1234}))\n");docker.chmod(0o755)
  http=port();env=os.environ.copy();env.update(PHYXI_STATE_DIR=str(d/'state'),PHYXI_PORT=str(http),PHYXI_ENABLE_HOST_SETUP='0',PHYXI_LLAMA_SERVER=str(llama.resolve()),PHYXI_BAD_RESPONSE=str(d/'bad'),PHYXI_CAPTURE_REQUEST=str(d/'request.json'),PATH=str(d)+os.pathsep+env['PATH'])
  if args.nginx:env['PHYXI_NGINX']=str(args.nginx.resolve())
  log=(d/'console.log').open('w');proc=subprocess.Popen([str(ROOT/'target/debug/phyxi-console')],env=env,stdout=log,stderr=log);token=''
  def call(path,method='GET',data=None,expected=200):
   req=urllib.request.Request(f'http://127.0.0.1:{http}/api'+path,data=json.dumps(data).encode() if data is not None else None,method=method,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'})
   try:r=urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req,timeout=40)
   except urllib.error.HTTPError as e:r=e
   value=json.load(r);assert r.status==expected,(path,r.status,value);return value
  def put(kind,id,data,revision=0,expected=200):return call(f'/catalog/{kind}/{id}','PUT',{'name':id,'revision':revision,'data':data},expected)
  def task(action,kind,id,expected="succeeded"):
   job=call(f'/actions/{action}?kind={kind}&id={id}','POST',expected=202)['id']
   for _ in range(240):
    row=next(j for j in call('/jobs') if j['id']==job)
    if row['status']!='running':assert row['status']==expected,(row,call(f'/jobs/{job}/events'));return row
    time.sleep(.25)
   raise AssertionError('task timeout')
  try:
   for _ in range(100):
    try:token=(d/'state/token').read_text();call('/catalog');break
    except OSError:time.sleep(.1)
   base=call('/config');model_data={'model_name':'composition-test','model_path':str(model.resolve()),'source':None}
   params={k:base[k] for k in ['engine','max_model_len','max_num_seqs','gpu_memory_utilization','tool_parser','reasoning_parser','verify_tools','verify_images']};params.update(engine='llama_cpu',max_model_len=512,max_num_seqs=1)
   put('models','m',model_data);put('runtimes','r',params)
   # Optional vLLM profiles round-trip independently of GPU allocation.
   advanced={**params,'engine':'vllm','max_model_len':8192,'max_num_seqs':8,'vllm':{'parameters':{'dtype':'bfloat16','pipeline-parallel-size':2,'enable-prefix-caching':False},'extra':{'block-size':16}}}
   put('runtimes','advanced',advanced)
   for invalid in [{'extra':{'host':'0.0.0.0'}},{'parameters':{'seed':-1}},{'parameters':{'compilation-config':{'backend':'foreign.module'}}}]:
    put('runtimes','invalid',{**advanced,'vllm':invalid},expected=400)
   put('runtimes','invalid',{**params,'vllm':advanced['vllm']},expected=400)
   assert call('/catalog')['records']['runtimes']['advanced']['data']['vllm']==advanced['vllm']
   g=call('/gateway')['config'];g['port']=port()
   # Persist an older gateway record without the new optional capacity fields.
   for field in ('worker_connections','connections_per_ip','request_body_mib'):g.pop(field)
   if not args.llama:g['read_timeout_seconds']=1
   put('gateways','g',{'deployment':'','config':g})

   put('images','i',{'reference':'vllm/vllm-openai@sha256:'+'a'*64});task('pull_image','images','i')
   gpu_dep={'model':'m','image':'i','runtime':'advanced','gpu_uuids':['GPU-00000000-0000-0000-0000-000000000001','GPU-00000000-0000-0000-0000-000000000002'],'port':port()}
   put('deployments','gpu',gpu_dep)
   preview=call('/deployments/gpu/preview');assert preview['config']['tensor_parallel']==1 and preview['config']['vllm']==advanced['vllm']
   put('deployments','gpu',{**gpu_dep,'gpu_uuids':gpu_dep['gpu_uuids'][:1]},1)
   call('/deployments/gpu/preview',expected=400)
   call('/catalog/deployments/gpu','DELETE')
   dep={'model':'m','image':'','runtime':'r','gpu_uuids':[],'port':port()}
   put('deployments','a',dep);put('deployments','b',dep)
   bindings={'gateway':'g','deployment':'a','credential_env':'OPENAI_API_KEY'}
   for field in ('gateway','deployment'):
    put('workspaces','w',{k:v for k,v in bindings.items() if k!=field},expected=400)
    for invalid in ('','missing'):
     put('workspaces','w',{**bindings,field:invalid},expected=400)
   put('workspaces','w',bindings)
   def publish():
    release=call('/workspaces/w/release')
    call('/workspaces/w/release','POST',{'revision':release['revision'],'fingerprint':release['draft_token']})
   def check_key_examples(env_name):
    doc=call('/workspaces/w/release')['published']
    assert doc['client']['credential_env']==env_name
    assert 'Bearer $'+env_name+'"' in doc['examples']['curl']
    assert 'os.environ['+json.dumps(env_name)+']' in doc['examples']['python']
   check_key_examples('OPENAI_API_KEY')
   put('deployments','bad',{**dep,'model':'missing'},expected=400)
   call('/catalog/models/m','DELETE',expected=400)
   call('/deployments/a/preview');started=task('start','deployments','a')
   assert started['composition']['dependencies']['model']['revision']==1
   call('/actions/stop?kind=deployments&id=b','POST',expected=400)
   task('verify','deployments','a')
   params['max_model_len']=1024;put('runtimes','r',params,1);put('runtimes','r',params,1,400)
   old=next(j for j in call('/jobs') if j['id']==started['id']);assert old['config']['max_model_len']==512
   assert call('/deployments/a/preview')['config']['max_model_len']==1024
   diff=call('/deployments/a/comparison');assert diff['running']['max_model_len']==512 and diff['draft']['max_model_len']==1024
   assert any(c['field']=='max_model_len' for c in diff['changes'])
   put('gateways','g',{'deployment':'a','config':g},1)
   client=call('/workspaces/w/export');assert client['model']=='composition-test' and client['opencode_v2']['providers']['phyxi']['settings']['apiKey']=='{env:OPENAI_API_KEY}' and token not in json.dumps(client)
   assert client['generation']=={} and 'temperature' not in client['request_template']
   generation={'temperature':0,'top_p':0.9,'max_tokens':128,'stop':['\nEND',' end ','结束'],'frequency_penalty':0.2,'presence_penalty':-0.5,'seed':0}
   workspace={**bindings,'credential_env':'PHYXI_API_KEY','generation':generation}
   for bad in [{'temperature':3},{'top_p':0},{'max_tokens':0},{'max_tokens':1.5},{'stop':['']},{'stop':'text'},{'stop':['1','2','3','4','5']},{'model':'override'}]:
    put('workspaces','w',{**workspace,'generation':bad},1,400)
   put('workspaces','w',workspace,1)
   put('workspaces','w',workspace,1,400)
   publish()
   check_key_examples('PHYXI_API_KEY')
   client=call('/workspaces/w/export')
   assert client['generation']==generation and token not in json.dumps(client)
   assert client['opencode_v2']['providers']['phyxi']['models']['composition-test']['body']==generation
   assert client['opencode_v2']['providers']['phyxi']['settings']['apiKey']=='{env:PHYXI_API_KEY}'
   for key,value in generation.items():assert client['request_template'][key]==value
   if not args.llama:
    request=urllib.request.Request(f'http://127.0.0.1:{dep["port"]}/v1/chat/completions',data=json.dumps(client['request_template']).encode(),headers={'Content-Type':'application/json'})
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request) as response:assert json.load(response)['choices']
    assert json.loads((d/'request.json').read_text())==client['request_template']
    trial=call('/workspaces/w/preview','POST',{'prompt':'test saved generation parameters'})
    for _ in range(100):
     result=call('/workspaces/w/preview/'+trial['job'])
     if result['status']!='running':break
     time.sleep(.05)
    assert result['result']['choices'][0]['finish_reason']=='stop'
    assert len(result['result']['choices'][0]['message']['content'])>65536
    assert trial['request']==json.loads((d/'request.json').read_text())
    assert trial['request']['temperature']==0
   put('workspaces','persistent',{**bindings,'credential_env':'OTHER_KEY','generation':generation})
   put('workspaces','w',{**workspace,'generation':{}},2)
   publish()
   cleared=call('/workspaces/w/export');assert cleared['generation']=={} and 'temperature' not in cleared['request_template']
   assert call('/catalog')['records']['workspaces']['persistent']['data']['generation']==generation
   call('/catalog/gateways/g','DELETE',expected=400)
   if args.nginx:
    pending=call('/gateways/g/readiness');assert pending['certificate_ready'] and pending['model_ready'] and not pending['running']
    task('gateway_start','gateways','g') # Test TLS preparation is automatic.
    ready=call('/gateways/g/readiness');assert ready['running'] and not ready['changed'] and ready['model_ready']
    if not args.llama:
     delay=(d/'request.delay');delay.touch()
     tls=ssl.create_default_context(cafile=str(d/'state/gateway/ca.pem'))
     opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),urllib.request.HTTPSHandler(context=tls))
     barrier=threading.Barrier(8)
     gateway_key=(d/'state/gateway/verification.token').read_text().strip()
     def client(_):
      barrier.wait(timeout=8)
      req=urllib.request.Request(f"https://localhost:{g['port']}/_verify/v1/models",headers={'Authorization':'Bearer '+gateway_key})
      with opener.open(req,timeout=8) as response:return response.status
     with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:assert list(pool.map(client,range(8)))==[200]*8
     delay.unlink()
     stream_body={'model':'composition-test','messages':[{'role':'user','content':'stream beyond idle timeout'}],'stream':True}
     stream_req=urllib.request.Request(f"https://localhost:{g['port']}/_verify/v1/chat/completions",data=json.dumps(stream_body).encode(),headers={'Authorization':'Bearer '+gateway_key,'Content-Type':'application/json'})
     began=time.monotonic()
     with opener.open(stream_req,timeout=5) as response:assert b'data: [DONE]' in response.read()
     assert time.monotonic()-began>g['read_timeout_seconds']
    original=call('/catalog')['records']['gateways']['g']
    edited=json.loads(json.dumps(original['data']));edited['config']['allowed_cidrs'].append('192.0.2.0/24')
    put('gateways','g',edited,original['revision'])
    changed=call('/gateways/g/readiness');assert changed['changed'] and changed['impact']['application']=='restart' and '允许来源网段' in changed['impact']['changes']
    put('gateways','other',{'deployment':'a','config':g})
    other=call('/gateways/other/readiness');assert other['other_running'] and not other['running']
    call('/catalog/gateways/other','DELETE')
    put('gateways','g',original['data'],original['revision']+1)
    assert not call('/gateways/g/readiness')['changed']
    published=task('publish','gateways','g')
    assert published['composition']['dependencies']['deployment']['dependencies']['runtime']['data']['max_model_len']==512
    assert call('/reports')['releases'][0]['composition']==published['composition']
    call('/actions/certificate?kind=gateways&id=g','POST',expected=400)
    if not args.llama:
     broken={**dep,'model_name':'fixture-start-failure'}
     put('deployments','a',broken,1)
     failed=task('redeploy','deployments','a','failed')
     assert '已恢复旧版本' in failed['step'],failed
     assert call('/gateways/g/readiness')['running']
     assert call('/deployments/a/comparison')['running']['model_name']=='composition-test'
    task('gateway_stop','gateways','g')
   dep['model_name']='renamed-service';put('deployments','a',dep,2 if args.nginx and not args.llama else 1)
   redeployed=task('redeploy','deployments','a');assert redeployed['config']['max_model_len']==1024 and redeployed['config']['model_name']=='renamed-service'
   diff=call('/deployments/a/comparison');assert diff['running']['model_name']=='renamed-service' and not diff['changes']
   task('stop','deployments','a') # Edited shared profiles do not prevent stopping the active instance.
   assert call('/deployments/a/comparison')['can_restore']
   restored=task('restore','deployments','a');assert restored['config']['model_name']=='composition-test'
   task('stop','deployments','a')
   call('/catalog/workspaces/w','DELETE');call('/catalog/gateways/g','DELETE',expected=400);call('/catalog/deployments/a','DELETE',expected=400);call('/catalog/deployments/b','DELETE')
   proc.terminate();proc.wait(timeout=10)
   proc=subprocess.Popen([str(ROOT/'target/debug/phyxi-console')],env=env,stdout=log,stderr=log)
   for _ in range(100):
    try:cat=call('/catalog');break
    except OSError:time.sleep(.1)
   assert cat['records']['workspaces']['persistent']['data']['generation']==generation
   assert cat['records']['runtimes']['advanced']['data']['vllm']==advanced['vllm']
   assert cat['records']['runtimes']['r']['revision']==2 and 'b' not in cat['records']['deployments']
   print('PASS: independent CRUD, reference protection, optimistic revision checks, composition, ownership, snapshot isolation, workspace export, persistence'+(' and real CPU/TLS publication' if args.llama else ' (protocol fixture)'))
  finally:
   proc.terminate();proc.wait(timeout=10);log.close()
if __name__=='__main__':main()
