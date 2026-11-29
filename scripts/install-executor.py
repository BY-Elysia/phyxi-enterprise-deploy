#!/usr/bin/env python3
"""Install/update the single-host executor and unprivileged console. Run as root on Ubuntu.
Docker and driver must already exist. No model, Nginx or Toolkit is installed here.
"""
import argparse, fcntl, getpass, grp, hashlib, importlib, json, os, pathlib, shutil, subprocess, sys
import nvidia_toolkit
p=argparse.ArgumentParser()
p.add_argument('--data-dir',type=pathlib.Path,help='Existing executor data directory or /srv/phyxi/data')
p.add_argument('--download-dir',type=pathlib.Path,help='Default directory for new weight downloads; preserve on upgrade when omitted')
source=p.add_mutually_exclusive_group(required=True)
source.add_argument('--image',help='Already imported image ID (sha256:...)')
source.add_argument('--bundle',action='store_true',help='Verify and import the surrounding offline release')
p.add_argument('--admin-password-file',type=pathlib.Path,help='Read the initial password from a file instead of prompting')
p.add_argument('--vllm-bin',type=pathlib.Path,action='append',help='Host vLLM executable, repeatable; preserve on upgrade when omitted')
p.add_argument('--model-root',type=pathlib.Path,action='append',help='Additional existing model directory, repeatable. Omit to retain previous roots.')
a=p.parse_args()
root=pathlib.Path(__file__).resolve().parents[1]
if os.geteuid()!=0:p.error('请在解压目录执行 sudo bash install.sh')
if sys.platform!='linux':p.error('请在 Linux 服务器上运行安装脚本')
if pathlib.Path('/.dockerenv').exists():p.error('Do not run in a container')
if not pathlib.Path('/run/systemd/system').is_dir():p.error('需要使用 systemd 的 Linux 宿主机')
manifest_file=root/'manifest.json'
if a.bundle and not manifest_file.is_file():p.error('请先完整解压离线安装包，再运行 install.sh')
lock=open('/run/phyxi-executor-install.lock','a')
try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
except BlockingIOError:p.error('已有安装正在进行，请稍后重试')
config=pathlib.Path('/etc/phyxi')
executor_env=config/'executor.env'
prior_settings=dict(line.split('=',1) for line in executor_env.read_text().splitlines() if '=' in line) if executor_env.exists() else {}
previous_dir=prior_settings.get('PHYXI_STATE_DIR')
data=(a.data_dir or pathlib.Path(previous_dir or '/srv/phyxi/data')).resolve()
if not str(data).startswith('/srv/') or any(c in str(data) for c in '\n\r $"\\,:;%'):p.error('Use a simple absolute /srv/ path')
if a.image and (len(a.image)!=71 or not a.image.startswith('sha256:') or any(c not in '0123456789abcdef' for c in a.image[7:])):p.error('Immutable image ID required')
for binary in a.vllm_bin or []:
    if not binary.is_absolute() or binary.name!='vllm' or not binary.is_file() or not os.access(binary,os.X_OK) or any(c in str(binary) for c in '\n\r $"\\,:;%'):
        p.error('Supply an existing absolute bin/vllm executable')
download_dir=prior_settings.get('PHYXI_DOWNLOAD_DIR','')
if a.download_dir is not None:
    if not a.download_dir.is_absolute() or not a.download_dir.is_dir():p.error('Download directory must be an existing absolute directory')
    download_dir=str(a.download_dir.resolve())
    if any(c in download_dir for c in '\n\r $"\\,:;%'):p.error('Unsupported download directory characters')
if a.model_root is None:
    model_roots=prior_settings.get('PHYXI_MODEL_ROOTS','')
else:
    roots=[]
    for path in a.model_root:
        if not path.is_absolute():p.error('Additional model roots must be absolute')
        path=path.resolve()
        if path==pathlib.Path('/') or not path.is_dir() or any(c in str(path) for c in '\n\r $"\\,:;%'):
            p.error('Additional model roots must be existing directories with simple absolute paths')
        roots.append(str(path))
    model_roots=':'.join(dict.fromkeys(roots))
def run(args,**kw):return subprocess.run(args,check=True,**kw)
def output(args):return subprocess.check_output(args,text=True).strip()
if not shutil.which('docker'):p.error('请先安装并启动 Docker Engine 和 Compose 插件')
run(['docker','compose','version'],stdout=subprocess.DEVNULL)
release_digest=None
if a.bundle:
    release_digest=hashlib.sha256(manifest_file.read_bytes()).hexdigest()
    print('正在校验并导入控制台镜像…',flush=True)
    try:
        a.image=importlib.import_module('console-image').prepare(bundle=root)
        import offline_vllm
        offline_vllm.prepare(root,json.loads(manifest_file.read_text())['revision'])
    except (ValueError,KeyError,TypeError,OSError,subprocess.CalledProcessError) as e:p.exit(1,f'镜像导入失败：{e}\n')
else:
    run(['docker','image','inspect',a.image],stdout=subprocess.DEVNULL)
auth=data.parent/'console-auth'
name='phyxi-managed-console-1'
existing=output(['docker','ps','-aq','--filter','name=^/'+name+'$'])
if existing:
    old=json.loads(output(['docker','inspect',name]))[0]
    labels=old['Config']['Labels']
    if labels.get('com.docker.compose.project')!='phyxi-managed' or labels.get('io.phyxi.role')!='console':p.error('Foreign console container')
    if (a.bundle and previous_dir==str(data) and prior_settings.get('PHYXI_CONTROL_IMAGE')==a.image
            and prior_settings.get('PHYXI_INSTALL_MANIFEST_SHA256')==release_digest
            and old['Image']==a.image and old['State'].get('Health',{}).get('Status')=='healthy'
            and old['State'].get('Running') and (auth/'admin.hash').is_file()
            and not any((a.download_dir,a.model_root,a.vllm_bin))
            and pathlib.Path('/run/phyxi/executor.sock').is_socket()
            and subprocess.run(['systemctl','is-active','--quiet','phyxi-executor']).returncode==0):
        print('当前版本已在运行。控制台 http://127.0.0.1:8765')
        sys.exit(0)
# Updates are maintenance operations; never silently interrupt an execution task.
if (data/'state.db').exists():
    import sqlite3
    with sqlite3.connect(f'file:{data}/state.db?mode=ro',uri=True) as db:
        if db.execute("select count(*) from jobs where status in ('running','pending')").fetchone()[0]:p.error('Wait for active jobs before updating')
if not (auth/'admin.hash').exists() and not (data/'admin.hash').exists():
    if a.admin_password_file:
        password=a.admin_password_file.read_text().rstrip('\r\n')
    else:
        if not sys.stdin.isatty():p.error('首次安装请在终端输入管理员密码，或使用 --admin-password-file')
        while True:
            password=getpass.getpass('设置 admin 密码（12–256 字节）：')
            if not 12<=len(password.encode())<=256:
                print('密码长度需要在 12–256 字节之间。');continue
            if password==getpass.getpass('再次输入密码：'):break
            print('两次密码不一致，请重新输入。')
    if not 12<=len(password.encode())<=256:p.error('管理员密码长度需要在 12–256 字节之间')
try:
    if grp.getgrnam('phyxi-console').gr_gid!=10001:p.error('phyxi-console group must use GID 10001')
except KeyError:
    try:grp.getgrgid(10001);p.error('GID 10001 belongs to another group')
    except KeyError:run(['groupadd','--gid','10001','--system','phyxi-console'])
# A dedicated group grants native workers read access only to platform-owned weights.
try:model_gid=grp.getgrnam('phyxi-model-read').gr_gid
except KeyError:
    run(['groupadd','--system','phyxi-model-read'])
    model_gid=grp.getgrnam('phyxi-model-read').gr_gid
install=pathlib.Path('/opt/phyxi-executor');install.mkdir(mode=0o755,exist_ok=True)
toolkit_dir = None
if manifest_file.is_file() and 'nvidia_toolkit_version' in json.loads(manifest_file.read_text()):
    toolkit_dir = nvidia_toolkit.stage(root / 'nvidia-toolkit', install, output(['dpkg', '--print-architecture']))
cid=output(['docker','create','--network','none',a.image])
try:run(['docker','cp',cid+':/usr/local/bin/phyxi-console',str(install/'phyxi-console.new')])
finally:run(['docker','rm',cid],stdout=subprocess.DEVNULL)
(install/'phyxi-console.new').chmod(0o755)
data.mkdir(mode=0o700,parents=True,exist_ok=True)
auth.mkdir(mode=0o700,exist_ok=True)
if not (auth/'admin.hash').exists():
    if (data/'admin.hash').exists():shutil.copy2(data/'admin.hash',auth/'admin.hash')
    else:
        run([str(install/'phyxi-console.new'),'--set-admin'],input=password,text=True,env={**os.environ,'PHYXI_STATE_DIR':str(auth)})
for f in [auth,*auth.iterdir()]:os.chown(f,10001,10001)
auth.chmod(0o700)
# Stop only this product's console. Existing inference containers remain independent.
if existing:run(['docker','stop',name])
subprocess.run(['systemctl','stop','phyxi-executor'],check=False,stderr=subprocess.DEVNULL)
if (install/'phyxi-console').exists():shutil.copy2(install/'phyxi-console',install/'phyxi-console.previous')
(install/'phyxi-console.new').replace(install/'phyxi-console')
config.mkdir(mode=0o700,exist_ok=True)
settings={'PHYXI_ROLE':'executor','PHYXI_STATE_DIR':str(data),'PHYXI_EXECUTOR_SOCKET':'/run/phyxi/executor.sock','PHYXI_DOCKER_HOST':'unix:///var/run/docker.sock','PHYXI_MANAGED_SERVICES':'1','PHYXI_CONTROL_IMAGE':a.image,'PHYXI_GATEWAY_CONTAINER':'phyxi-managed-gateway','PHYXI_ENABLE_HOST_SETUP':'1'}
if release_digest:
    settings['PHYXI_INSTALL_MANIFEST_SHA256'] = release_digest
if toolkit_dir:
    settings['PHYXI_TOOLKIT_DEB_DIR'] = str(toolkit_dir)
vllm_bins=prior_settings.get('PHYXI_VLLM_BIN','')
if a.vllm_bin:
    vllm_bins=':'.join(str(path) for path in a.vllm_bin)
settings['PHYXI_WEIGHT_READER_GID']=str(model_gid)
if vllm_bins:settings['PHYXI_VLLM_BIN']=vllm_bins
if download_dir:settings['PHYXI_DOWNLOAD_DIR']=download_dir
if model_roots:settings['PHYXI_MODEL_ROOTS']=model_roots
executor_env.write_text(''.join(k+'='+v+'\n' for k,v in settings.items()));executor_env.chmod(0o600)
shutil.copy2(root/'deployment/phyxi-executor.service','/etc/systemd/system/phyxi-executor.service')
run(['systemctl','daemon-reload']);run(['systemctl','enable','--now','phyxi-executor'])
import time
for _ in range(50):
    if pathlib.Path('/run/phyxi/executor.sock').exists():break
    time.sleep(.1)
else:raise SystemExit('Executor failed to start; inspect journalctl -u phyxi-executor')
envfile=data/'console.env'
envfile.write_text('PHYXI_DATA_DIR='+str(data)+'\nPHYXI_CONSOLE_AUTH_DIR='+str(auth)+'\nPHYXI_CONTROL_IMAGE='+a.image+'\n');envfile.chmod(0o600)
run(['docker','compose','--env-file',str(envfile),'-f',str(root/'deployment/compose.executor.yaml'),'up','-d','--no-build','--pull','never','--wait','console'])
print('安装完成。管理员账号 admin，控制台 http://127.0.0.1:8765（可通过 SSH 隧道访问）。')
