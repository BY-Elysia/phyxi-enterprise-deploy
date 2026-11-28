#!/usr/bin/env python3
"""Protocol fixture for text/SSE/image/tool acceptance and fail-closed results; no model weights."""
import json,os,pathlib,socket,subprocess,tempfile,time,urllib.request,shutil
ROOT=pathlib.Path(__file__).resolve().parents[1]
CURL=r'''#!/usr/bin/env python3
import sys,json,hashlib,os,pathlib,time
args=sys.argv[1:];urls=[x for x in args if x.startswith(('https://hf-mirror.com/','https://huggingface.co/'))]
if not urls:os.execv(os.environ['PHYXI_REAL_CURL'],[os.environ['PHYXI_REAL_CURL'],*args])
url=urls[0];data=b'fixture-gguf'
if '/api/models/' in url:
 revision=url.split('/revision/')[1].split('?')[0];revision=revision if len(revision)==40 else '1'*40;digest='0'*64 if pathlib.Path(os.environ['PHYXI_BAD_DOWNLOAD']).exists() else hashlib.sha256(data).hexdigest()
 print(json.dumps({'sha':revision,'siblings':[{'rfilename':'tiny.gguf','lfs':{'sha256':digest,'size':len(data)}}]}))
else:
 target=pathlib.Path(args[args.index('--output')+1])
 if pathlib.Path(os.environ['PHYXI_BAD_DOWNLOAD']).with_suffix('.slow').exists():
  target.write_bytes(data[:5]);time.sleep(10)
 target.write_bytes(data)
 print('#### 100.0%',file=sys.stderr)
'''
def port():
 with socket.socket() as s:s.bind(('127.0.0.1',0));return s.getsockname()[1]
def main():
 with tempfile.TemporaryDirectory(prefix='phyxi-contract-') as td:
  d=pathlib.Path(td);fake=d/'llama-server';shutil.copyfile(ROOT/"scripts/fixtures/llama_server.py",fake);fake.chmod(0o755);(d/'dummy.gguf').touch();http_port=port()
  docker=d/'docker';docker.write_text('#!/bin/sh\nexit 0\n');docker.chmod(0o755)
  curl=d/'curl';curl.write_text(CURL);curl.chmod(0o755)
  env=os.environ.copy();env.update(PHYXI_REAL_CURL=shutil.which('curl'),PHYXI_BAD_DOWNLOAD=str(d/'bad-download'),PHYXI_STATE_DIR=str(d/'state'),PHYXI_PORT=str(http_port),PHYXI_LLAMA_SERVER=str(fake),PHYXI_BAD_RESPONSE=str(d/'bad'),PATH=str(d)+os.pathsep+env['PATH'])
  proc=subprocess.Popen([str(ROOT/'target/debug/phyxi-console')],env=env,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL);token=''
  def call(path,method='GET',body=None):
   q=urllib.request.Request(f'http://127.0.0.1:{http_port}/api'+path,headers={'Authorization':'Bearer '+token,'Content-Type':'application/json'},method=method,data=json.dumps(body).encode() if body is not None else None)
   return json.load(urllib.request.build_opener(urllib.request.ProxyHandler({})).open(q,timeout=5))
  def task(action):
   id=call('/actions/'+action,'POST')['id']
   for _ in range(100):
    job=next(j for j in call('/jobs') if j['id']==id)
    if job['status']!='running':return job
    time.sleep(.1)
   raise AssertionError('timeout')
  try:
   for _ in range(100):
    try:token=(d/'state/token').read_text();call('/config');break
    except OSError:time.sleep(.05)
   download=call('/config');download.update(engine='llama_cpu',source={'repo':'test/tiny','revision':'a'*40,'file':'tiny.gguf'},model_path=str(d/'dummy.gguf'),max_num_seqs=1,max_model_len=512,port=port());call('/config','PUT',download)
   downloaded=task('download');assert downloaded['status']=='succeeded'
   assert downloaded['progress']['kind']=='weights' and downloaded['progress']['percent']==100.0
   assert downloaded['progress']['file_index']==downloaded['progress']['file_total']==1
   assert downloaded['progress']['bytes_ready']==downloaded['progress']['bytes_total']==len(b'fixture-gguf')
   assert downloaded['progress']['files_completed']==1
   cached=pathlib.Path(call('/config')['model_path']);assert cached.read_bytes()==b'fixture-gguf';assert cached.parent.joinpath('phyxi-manifest.json').exists()
   download['source']['revision']='c'*40;call('/config','PUT',download);(d/'bad-download.slow').touch()
   pending=call('/actions/download','POST')['id']
   for _ in range(50):
    running=next(j for j in call('/jobs') if j['id']==pending)
    if (running.get('progress') or {}).get('file_bytes')==5:break
    time.sleep(.1)
   assert running['status']=='running' and running['progress']['bytes_ready']==5 and running['progress']['bytes_total']==len(b'fixture-gguf'),running
   call('/actions/cancel?job_id='+pending,'POST')
   for _ in range(30):
    stopped=next(j for j in call('/jobs') if j['id']==pending)
    if stopped['status']=='cancelled':break
    time.sleep(.1)
   assert stopped['status']=='cancelled',stopped
   assert not pathlib.Path(call('/config')['model_path']).exists()
   (d/'bad-download.slow').unlink();assert task('download')['status']=='succeeded'
   (d/'bad-download').touch();download['source']['revision']='b'*40;call('/config','PUT',download);assert task('download')['status']=='failed';assert not pathlib.Path(call('/config')['model_path']).exists()
   c=call('/config');c.update(engine='llama_cpu',source=None,model_path=str(d/'dummy.gguf'),max_num_seqs=1,max_model_len=512,verify_code=True,verify_tools=True,verify_images=True,port=port());call('/config','PUT',c)
   assert task('start')['status']=='succeeded';assert task('verify')['status']=='succeeded'
   r=call('/reports')['verification'];assert r['passed'] and len(r['cases'])==6
   (d/'bad').touch();assert task('verify')['status']=='failed';assert call('/reports')['verification']['passed'] is False
   assert call('/reports')['releases'] is None
   assert task('stop')['status']=='succeeded'
   print('PASS: artifact manifest/SHA256 verification and checksum rejection; text, SSE, image and two-turn tools protocol; empty completion fails and replaces stale success report')
  finally:proc.terminate();proc.wait(timeout=5)
if __name__=='__main__':main()
