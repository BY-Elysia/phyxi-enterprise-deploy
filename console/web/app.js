import {renderEnginePerformance} from "./ui/features/engine-performance.js";
import {workspaceOverview,workspaceMembers,workspaceDocs,workspaceUsage} from './ui/features/workspace.js';
import { createApi } from './ui/core/api.js';
import { startPolling } from './ui/core/poll.js';
import { React, createView } from './ui/core/view.js';
import { Navigation } from './ui/navigation.js';
import { Catalog } from './ui/catalog.js';
import { createCertificateEditor } from './ui/features/certificates.js';
import { AuditFeed, auditOutcome } from './ui/features/audit.js';
import { createLogs } from './ui/features/logs.js';
import { vllmRows } from './ui/features/runtime-options.js';
import { requestSettings } from './ui/features/generation.js';
import { filterJobs, TaskList } from './ui/features/tasks.js';
const $=id=>document.getElementById(id);
const titles={deployments:'部署实例',models:'模型权重',images:'推理镜像',runtimes:'推理参数',gateways:'网关',workspaces:'模型 API 接入',environment:'服务器',logs:'运行日志',tasks:'执行任务',audit:'管理员审计',inference:'模型服务监控',usage:'请求与用量',reports:'验收与发布'};
const recordTitles={...titles,workspaces:'API 项目'};
const descriptions={workspaces:'选择要开放的模型实例，为团队成员提供密钥和接口文档。'};
const actionNames={restore:'恢复上一版',preview:'模型试跑',services_start:'准备网关服务',services_stop:'停止网关服务',management_start:'启用控制台 HTTPS',management_stop:'关闭控制台 HTTPS',start:'启动模型服务',redeploy:'重新部署',stop:'停止模型服务',download:'下载权重',pull_image:'下载推理引擎镜像',certificate:'校验证书 / 生成测试证书',gateway_start:'启动网关',gateway_apply:'使新配置生效（无需重启）',gateway_stop:'停止网关',verify:'运行验收',publish:'验收并记录发布版本',prepare:'安装 NVIDIA 容器工具',repair_toolkit:'修复 Docker GPU 配置',verify_gpu:'验证 GPU 容器访问'};
const states={running:'执行中',succeeded:'成功',failed:'失败',cancelled:'已取消',interrupted:'已中断'};
const engineNames={vllm:'vLLM',sglang:'SGLang',lmdeploy:'LMDeploy',llama_cpu:'llama.cpp（CPU 测试）'};
const engineName=value=>engineNames[value]||'未选择推理引擎';
const instanceState=value=>({running:'运行中',starting:'加载模型中',unconfirmed:'进程归属待核实',residual:'仍有工作进程',absent:'未部署',exited:'已停止',created:'已创建，尚未启动',restarting:'正在重启',paused:'已暂停',dead:'异常退出',foreign:'存在其他服务的容器'}[value]||'状态未知');
let imageSourceLoadSequence=0;
let detailPage='overview',auditRows=[],acceptanceSequence=0,reportJob='';
let presets={images:[],models:[],endpoints:[]},presetsRequest;
let modelMode=sessionStorage.getItem('phyxi-model-tab')==='library'?'library':'discover';
let imageMode=sessionStorage.getItem('phyxi-image-tab')==='library'?'library':'discover';
let gatewayListLoading=false,gatewayWorkflowSequence=0,gatewayWorkflowSignature='';
let managedServices=false,filterText='',jobsSignature='',environmentBusy=false,detailId='',authMode='token',csrf='',comparisonUpdated=0;
let token=sessionStorage.getItem('phyxi-token')||'',catalog={},catalogLoaded=false,view='deployments',selection={},connected=false,busy=false,jobs=[],activeJob='',runtime={};

const fields={
 models:[['model_name','默认服务模型名','text','phyxi-model'],['source_repo','模型仓库','optional',''],['source_endpoint','下载站点','endpoint',''],['source_revision','仓库版本','optional','main'],['source_file','GGUF 文件（可选）','optional','']],
 images:[['engine','推理引擎','gpu-engine','vllm'],['reference','Docker 镜像地址（标签或摘要）','text','']],
 runtimes:[['engine','推理引擎','engine','vllm'],['max_model_len','上下文长度','number',8192],['max_num_seqs','最大并发序列','number',8],['gpu_memory_utilization','显存使用比例','decimal',0.85],['tool_parser','工具解析器（可选）','optional',''],['reasoning_parser','思考解析器（可选）','optional',''],['verify_code','验收代码修复','checkbox',false],['verify_tools','验收工具调用','checkbox',false],['verify_images','验收图片理解','checkbox',false]],
 deployments:[['mode','接入方式','inference-mode','container'],['native_binary','本机 vLLM 程序','binary',''],['model_name','服务模型名','optional',''],['model','模型权重','ref:models',''],['image','推理引擎镜像（CPU 可留空）','ref:images',''],['runtime','推理参数方案','ref:runtimes',''],['gpu_uuids','NVIDIA GPU UUID（多卡用逗号分隔）','optional',''],['port','API 端口','number',18000]],
 gateways:[['deployment','网关验收实例（可选）','ref:deployments',''],['domain','访问域名 / IP','text',''],['bind_ip','监听 IPv4','text','127.0.0.1'],['port','HTTPS 端口','number',18443],['allowed_cidrs','允许来源网段（逗号分隔）','text','127.0.0.1/32'],['tls_mode','证书模式','tls','enterprise'],['connections_per_ip','每个来源 IP 的并发上限（0 为不限）','number',0],['read_timeout_seconds','推理连接空闲超时（秒）','number',3600],['request_body_mib','请求体上限（MiB，0 为不限）','number',64],['worker_connections','每个网关工作进程的连接容量','number',4096]],
 workspaces:[['deployment','部署实例','ref:deployments',''],['gateway','网关','ref:gateways',''],['credential_env','客户端凭据环境变量名','text','OPENAI_API_KEY']]
};
const api=createApi({
 headers:()=>authMode==='token'?{Authorization:'Bearer '+token}:{'X-CSRF-Token':csrf},
 onUnauthorized:()=>{connected=false;location.replace('/login');},
});
let noticeTimer;
function notice(t,error=false){clearTimeout(noticeTimer);const box=$('notice');box.replaceChildren();box.className=error?'error':'';if(!t)return;const text=document.createElement('span');text.textContent=t;const close=document.createElement('button');close.type='button';close.className='notice-close';close.setAttribute('aria-label','关闭提示');close.textContent='×';close.onclick=()=>notice('');box.append(text,close);noticeTimer=setTimeout(()=>notice(''),error?10000:6000);}
function safe(fn){return async()=>{try{notice('');await fn();}catch(e){notice(e.message,true);}};}
function button(text,fn){const b=document.createElement('button');b.textContent=text;b.onclick=safe(fn);return b;}
function confirmAction({title,description,accept='确认',danger=false,facts=[]}){const dialog=$('action-confirm');if(dialog.open)return Promise.resolve(false);$('confirm-title').textContent=title;$('confirm-description').textContent=description;$('confirm-accept').textContent=accept;$('confirm-accept').className=danger?'danger-solid':'primary';dialog.classList.toggle('destructive',danger);$('confirm-icon').textContent=danger?'!':'→';$('confirm-facts').replaceChildren();$('confirm-facts').hidden=!facts.length;for(const [label,value]of facts){const row=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=String(value);row.append(dt,dd);$('confirm-facts').append(row);}dialog.returnValue='';return new Promise(resolve=>{dialog.addEventListener('close',()=>resolve(dialog.returnValue==='confirmed'),{once:true});dialog.showModal();$('confirm-cancel').focus();});}
$('confirm-accept').onclick=()=>$('action-confirm').close('confirmed');
$('confirm-cancel').onclick=$('confirm-close').onclick=()=>$('action-confirm').close('cancelled');
$('action-confirm').addEventListener('cancel',e=>{e.preventDefault();$('action-confirm').close('cancelled');});
function name(kind,id){return catalog[kind]?.[id]?.name||'尚未选择';}
function record(){return catalog[view]?.[selection[view]];}
function summary(kind,data){
 if(kind==='deployments'&&data.mode==='external')return `已有服务 · ${data.model_name} · http://127.0.0.1:${data.port}/v1`;
 if(kind==='deployments'&&data.mode==='native')return `本机 vLLM · ${name('models',data.model)} · :${data.port}`;
if(kind==='deployments')return `${name('models',data.model)} / ${data.image?name('images',data.image):catalog.runtimes?.[data.runtime]?.data.engine==='llama_cpu'?'CPU 测试，无需镜像':'未选择推理引擎镜像'} / ${name('runtimes',data.runtime)} · :${data.port}`;if(kind==='gateways')return `${data.config.domain}:${data.config.port} → ${name('deployments',data.deployment)}`;if(kind==='workspaces')return [data.deployment&&name('deployments',data.deployment),name('gateways',data.gateway)].filter(Boolean).join(' · ');if(kind==='models')return data.source?.repo||data.model_path;if(kind==='images')return engineName(data.engine)+' · '+imageVersionLabel(data.reference);return `${engineName(data.engine)} · 上下文 ${data.max_model_len} · 并发 ${data.max_num_seqs}`;}
function showView(key){
 if(key.split('/').slice(0,2).join('/')==='logs/access'){key='logs/calls';history.replaceState(null,'','#logs/calls');}
 notice('');const previousView=view;$('deployment-check-result').hidden=true;$('selected-output').hidden=true;
 if(key==='logs/requests'||key.startsWith('logs/requests/')){key=key.replace('logs/requests','logs/calls');history.replaceState(null,'','#'+key);}
 if(key.split('/')[0]==='operations'){key='gateways';history.replaceState(null,'','#gateways');}
 const parts=key.split('/');view=titles[parts[0]]?parts[0]:'deployments';
 if(previousView!==view){filterText='';$('catalog-search').value='';}
 detailId=Boolean(fields[view])&&parts[1]?decodeURIComponent(parts[1]):'';
 detailPage=parts[2]||'overview';if(view==='workspaces'&&detailPage==='access')detailPage='members';if(view==='workspaces'&&detailPage==='export')detailPage='docs';if(detailId)selection[view]=detailId;
 const path=detailId?view+'/'+encodeURIComponent(detailId)+(detailPage!=='overview'?'/'+detailPage:''):['logs','usage','reports','tasks'].includes(view)?key:view;
 if(location.hash.slice(1)!==path)history.pushState(null,'','#'+path);
 document.body.classList.toggle('project-detail',view==='workspaces'&&Boolean(detailId));document.body.classList.toggle('environment-page',view==='environment');document.body.classList.toggle('deployment-detail',Boolean(detailId));$('deployment-back').hidden=!detailId;
 $('deployment-back').textContent='← 返回'+recordTitles[view]+'列表';$('catalog-list').hidden=Boolean(detailId);
 $('page-title').textContent=titles[view];$('breadcrumb').textContent=titles[view];$('page-description').textContent=descriptions[view]||'';document.title='PhySpace · '+titles[view];
 const observing=view==='usage'||view==='inference';
 $('inference-tabs').hidden=!observing;
 if(observing){
  $('page-title').textContent='模型服务监控';
  for(const tab of $('inference-tabs').children){
   if(tab.hash==='#'+view)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  }
 }
 const operation=view==='tasks'||view==='audit';
 $('operation-tabs').hidden=!operation;
 if(operation){
  $('page-title').textContent='操作记录';
  $('breadcrumb').textContent='操作记录 / '+titles[view];
  for(const tab of $('operation-tabs').children){
   if(tab.hash==='#'+view)tab.setAttribute('aria-current','page');else tab.removeAttribute('aria-current');
  }
 }
 if(view==='tasks'&&parts[1]){
  activeJob=decodeURIComponent(parts[1]);
  $('job-area').value='all';$('job-state').value='all';$('job-search').value='';
 }
 renderNavigation({titles,active:view,paths:navPaths,onNavigate:key=>safe(()=>showView(key))()});
 $('image-settings').hidden=view!=='images';
 if(view!=='gateways'||detailPage!=='certificates')certificates.leave();$('certificate-editor').hidden=true;$('detail-content').hidden=true;$('detail-navigation').hidden=true;
 $('deployment-overview').hidden=view!=='deployments'||Boolean(detailId);
 $('create').hidden=!fields[view]||Boolean(detailId);
 $('catalog-view').hidden=!fields[view];for(const key of ['environment','logs','tasks','audit','inference','usage','reports'])$(key+'-view').hidden=key!==view;
 if(fields[view])render();
 if(connected)loadViewPresets();
 if(connected&&view==='images')loadImageSources().catch(e=>notice(e.message,true));
 if(connected&&view==='environment')inspect().catch(e=>notice(e.message,true));
 if(view==='logs'){logs.configure(parts[1],parts[2]?decodeURIComponent(parts[2]):'');if(connected)logs.refresh();}
 if(connected&&view==='inference')openEngineHistory();
 if(connected&&view==='usage')workspaceUsage($('usage-view'),api,button,catalog.workspaces||{},decodeURIComponent(location.hash.split('/')[1]||''));
 if(connected&&view==='audit')auditView().catch(e=>notice(e.message,true));
 if(connected&&view==='reports')openReports();
 if(connected&&view==='tasks')refresh().catch(e=>notice(e.message,true));
}

const navPaths={inference:'M3 3v17h18 M6 15l4-5 4 3 6-8',deployments:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',models:'M12 3 3 8l9 5 9-5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',images:'M4 4h16v16H4z M4 9h16 M9 9v11',runtimes:'M4 7h16 M4 17h16 M8 4v6 M16 14v6',gateways:'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3z M8 12l3 3 5-6',workspaces:'M3 5h18v13H3z M8 22h8 M12 18v4',environment:'M3 4h18v6H3z M3 14h18v6H3z M7 7h1 M7 17h1',logs:'M3 5h18M3 12h4l3-5 4 10 3-5h4M3 20h18',tasks:'M7 4h14v17H3V4h4 M8 2h8v4H8z M7 11h10 M7 16h7',reports:'M4 3h12l4 4v14H4z M8 12l3 3 5-5'};
const renderNavigation=createView($('navigation'),Navigation);
const renderCatalog=createView($('records'),Catalog);
const renderAuditFeed=createView($('management-audit'),AuditFeed);
const renderTaskList=createView($('jobs'),TaskList);
const renderModels=createView($('model-discovery'),React.lazy(()=>import('./ui/features/models.js')));
const renderImages=createView($('image-market'),React.lazy(()=>import('./ui/features/images.js')));
$('catalog-search').oninput=e=>{filterText=e.target.value.trim().toLowerCase();render();};
window.addEventListener('hashchange',()=>{showView(location.hash.slice(1));});
function ensurePresets(){
 presetsRequest??=api('/presets').then(data=>{presets=data;}).catch(error=>{presetsRequest=null;throw error;});
 return presetsRequest;
}
function loadViewPresets(){
 if(['models','images','runtimes'].includes(view)||(view==='deployments'&&detailId)){
  const target=view;
  ensurePresets().then(()=>{if(view===target)render();}).catch(error=>notice(error.message,true));
 }
}
async function load(){
 catalog=(await api('/catalog')).records;
 catalogLoaded=true;
 if(view==='environment')managementSettings();
 render();
}
function emptyState(title,description){const box=document.createElement('div');box.className='empty-state';const icon=document.createElement('span');icon.className='empty-icon';icon.textContent='◇';icon.setAttribute('aria-hidden','true');const h=document.createElement('h3');h.textContent=title;const p=document.createElement('p');p.textContent=description;box.append(icon,h,p);return box;}
function resourceFacts(kind,data){
 const rt=catalog.runtimes?.[data.runtime]?.data,model=catalog.models?.[data.model]?.data;
 if(kind==='deployments')return [['模型',model?.model_name||'尚未选择'],['推理后端',rt?.engine==='llama_cpu'?'llama.cpp':engineName(rt?.engine)],['计算资源',rt?.engine==='llama_cpu'?'CPU':data.gpu_uuids?.length?data.gpu_uuids.length+' GPU':data.mode==='native'?'由 vLLM 选择':'未分配 GPU'],['上下文长度',rt?rt.max_model_len+' tokens':'尚未选择'],['API 端口',data.port]];
 if(kind==='models')return [['服务模型名',data.model_name],['来源',data.source?.repo||'服务器本地文件'],['版本',data.source?.revision||'本地权重'],['权重路径',data.model_path]];
 if(kind==='images')return [['推理后端',engineName(data.engine)],['镜像版本',imageVersionLabel(data.reference)],['镜像地址',data.reference]];
 if(kind==='runtimes')return [['推理后端',engineName(data.engine)],['上下文长度',data.max_model_len+' tokens'],['最大并发',data.max_num_seqs],['显存策略',data.engine==='llama_cpu'?'不适用':Math.round(data.gpu_memory_utilization*100)+'%'+(data.engine==='lmdeploy'?' 空闲显存 / KV 缓存':'')]];
 if(kind==='gateways')return [['访问域名',data.config.domain],['HTTPS 端口',data.config.port],['关联部署',name('deployments',data.deployment)],['证书模式',data.config.tls_mode==='enterprise'?'CA 签发的证书':'本地自签']];
 const gateway=catalog.gateways?.[data.gateway];
 const deployment=catalog.deployments?.[data.deployment||gateway?.data.deployment];
 const modelName=deployment?.data.model_name||catalog.models?.[deployment?.data.model]?.data.model_name;
 return [['服务模型名',modelName],['部署实例',deployment?.name],['接入网关',gateway?.name]];
}
function deploymentBadge(id){
 const value=runtime.state==='unknown'?'unknown':runtime.composition?.id===id?runtime.state:'absent';
 return {value,label:value==='absent'?'未运行':instanceState(value)};
}
function renderCards(){
 const kind=view;
 const all=Object.entries(catalog[kind]||{});
 const visible=all.filter(([,record])=>!filterText||(record.name+' '+summary(kind,record.data)).toLowerCase().includes(filterText));
 $('record-count').textContent=filterText?`${visible.length} / ${all.length}`:String(all.length);
 renderCatalog({
  kind,label:recordTitles[kind],icon:kind==='deployments'?'M5 4h14v6H5z M5 14h14v6H5z M8 7h.01 M12 7h4 M8 17h.01 M12 17h4':navPaths[kind],
  entries:visible.map(([id,record])=>({
   id,record,facts:resourceFacts(kind,record.data),state:kind==='deployments'?deploymentBadge(id):null,
  })),
  filterActive:Boolean(filterText),
  onOpen:id=>showView(kind+'/'+encodeURIComponent(id)),
  onEdit:id=>safe(()=>view===kind&&edit(id))(),
  onCommit:()=>refreshGatewayList().catch(error=>notice(error.message,true)),
 });
}
function render(){
 if(!fields[view])return;
 $('create').disabled=!catalogLoaded;
 $('records').setAttribute('aria-busy',String(!catalogLoaded));
 if(!catalogLoaded){
  $('record-count').textContent='';
  $('records').textContent='正在读取配置…';
  $('selection-panel').hidden=true;
  return;
 }
 updateAssetSurface();
 if(view==='models'&&!detailId&&modelMode==='discover'&&presets.models.length)renderModelMarket();
 if(view==='images'&&!detailId&&imageMode==='discover'&&presets.images.length)renderImageMarket();
 $('list-title').textContent=(view==='workspaces'?'全部 ':'全部')+(view==='gateways'?'入口':view==='deployments'?'部署':recordTitles[view]);
 $('create').textContent=(view==='workspaces'?'＋ 新建 ':'＋ 新建')+(view==='gateways'?'访问入口':recordTitles[view]);
 if(!$('catalog-list').hidden)renderCards();
 renderOverview();
 renderSelection();
}

function output(v){$('selected-output').hidden=false;$('selected-output').textContent=typeof v==='string'?v:JSON.stringify(v,null,2);}
function renderSelection(){
 $('gateway-workflow').hidden=true;
 const r=detailId?record():null;
 if(detailId){
  $('page-title').textContent=r?.name||'配置不存在';
  $('breadcrumb').textContent=titles[view]+' / '+(r?.name||'未找到');
  $('page-description').textContent=r?'':'此配置可能已被删除，请返回列表。';
  document.title='PhySpace · '+(r?.name||'配置不存在');
 }
 $('selection-panel').hidden=!r;
 $('selection-panel').dataset.kind=view;
 if(!r)return;
 $('selected-name').textContent=r.name;
 $('selected-info').textContent=view==='gateways'?`https://${r.data.config.domain}:${r.data.config.port}`:summary(view,r.data);
 $('selected-actions').replaceChildren();
 const id=selection[view],kind=view;
 const actions={models:['download'],images:['pull_image'],deployments:r.data.mode==='external'?[]:['start','redeploy','stop'],gateways:[],runtimes:[],workspaces:[]};
 for(const action of actions[kind]){
  if(action==='pull_image'&&r.data.reference.startsWith('sha256:'))continue;
  if(action==='download'&&!r.data.source)continue;
  const b=button(actionNames[action],()=>submit(action,kind,id));
  if(['start','download','pull_image','gateway_start'].includes(action))b.className='primary';
  if(['stop','gateway_stop'].includes(action))b.className='quiet danger';
  if(kind==='deployments'&&['start','stop','redeploy','verify'].includes(action)){b.dataset.instanceAction=action;b.dataset.deployment=id;}
  $('selected-actions').append(b);
 }
 if(['models','images','runtimes'].includes(kind))$('selected-actions').append(button('编辑配置',()=>edit(id)));
 if(['models','images'].includes(kind))resourceDetails(kind,r.data,id);
 if(kind==='models')$('selected-actions').append(button('检查服务器权重文件',()=>assetStatus(kind,id)));
 if(kind==='deployments'){
  $('deployment-check-result').hidden=true;
  $('selected-actions').append(button('编辑部署配置',()=>edit(id)));
  if(r.data.mode!=='external'){
   const check=button('检查配置组合与变更',()=>checkDeployment(id,check));
   $('selected-actions').prepend(check);
   const logs=button('查看运行日志',()=>showView('logs/model/'+encodeURIComponent(id)));
   $('selected-actions').append(logs);
  }
 }
 if(kind==='images')$('selected-actions').append(button('检查服务器镜像',()=>assetStatus(kind,id)));
 if(kind==='workspaces')renderWorkspace(id);
 $('asset-readiness').hidden=!['models','images','deployments','runtimes'].includes(kind);
 if(kind==='runtimes')runtimeDetails(r.data,id);
 if(kind==='deployments'){
  if(detailPage==='performance'){const box=$('detail-content');box.hidden=false;box.replaceChildren();$('asset-readiness').hidden=true;refreshEnginePerformance(id);}
  else deploymentDetails(id).catch(e=>notice(e.message,true));
 }
 if(['models','images'].includes(kind))assetStatus(kind,id).catch(e=>notice(e.message,true));
 if(['gateways','workspaces','deployments'].includes(kind))renderDetailNavigation(kind,id);
 if(kind==='gateways'){
  if(detailPage==='certificates'){$('certificate-editor').hidden=false;certificates.enter(id);}
  else gatewayWorkflow(id).catch(e=>gatewayWorkflowError(id,e));
 }
 updateActionAvailability();
 renderProgress().catch(e=>notice(e.message,true));
}
async function submit(action,kind,id){
 if(action==='download'&&kind==='models'){
  const p=await api('/models/'+encodeURIComponent(id)+'/download-preview');
  if(!await confirmAction({title:'下载模型权重',description:'预计体积按固定版本的文件清单计算，已校验的权重可复用。',accept:'下载权重',facts:[['目标路径',p.path],['预计体积',p.estimated_bytes==null?'未知':bytes(p.estimated_bytes)],['目标磁盘可用',p.available_bytes==null?'未知':bytes(p.available_bytes)]]}))return;
 }
if(['services_stop','management_start','management_stop'].includes(action)&&!await confirmAction({title:actionNames[action],description:action==='services_stop'?'将停止 Nginx 网关，所有经过网关的客户端请求及控制台 HTTPS 入口会中断；正在处理的请求也可能断开。模型容器继续运行，SSH 隧道和控制台继续可用。':action==='management_start'?'使用此网关的CA 签发的证书、域名、监听地址和来源限制，在 8443 端口启用控制台 HTTPS 登录入口；不启动模型。':'关闭控制台 HTTPS 入口；SSH 隧道仍可访问控制台。',accept:actionNames[action],danger:action!=='management_start'}))return;if(['start','redeploy'].includes(action)&&kind==='deployments'){const plan=await api(`/deployments/${id}/preview`);await deploymentDetails(id);if(!await confirmAction({title:actionNames[action],description:action==='redeploy'?'将停止当前模型及关联网关，再按新配置启动。服务会短暂中断；失败时需检查任务记录并恢复。':'将按以下配置启动模型服务，启动后占用对应的计算资源。',accept:actionNames[action],danger:action==='redeploy',facts:[['部署实例',name(kind,id)],['服务模型名',plan.config.model_name],['推理引擎',engineName(plan.config.engine)],['上下文长度',plan.config.max_model_len]]}))return;}if(['stop','gateway_stop','prepare','repair_toolkit'].includes(action)&&!await confirmAction({title:actionNames[action],description:action==='stop'?'停止后，此模型服务将无法处理请求。已保存的配置、权重和镜像会保留。':action==='gateway_stop'?'停止后，客户端将无法通过此网关访问模型服务。模型实例继续运行。':'将检查并安装或修复宿主机的 NVIDIA 容器支持，不替换显卡驱动。必要时会重启 Docker，控制台短暂断开；存在其他运行容器或 GPU 任务时拒绝变更。',accept:actionNames[action],danger:true,facts:kind?[['操作对象',name(kind,id)],...(action==='gateway_stop'?[['影响的 API 项目',Object.values(catalog.workspaces||{}).filter(r=>r.data.gateway===id).map(r=>r.name).join('、')||'无']]:[])]:[]}))return;const suffix=kind?`?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`:'';const job=await api('/actions/'+action+suffix,{method:'POST'});activeJob=job.id;if(view==='reports'&&['publish','verify'].includes(action))reportJob=job.id;notice(actionNames[action]+'已提交，执行结果和日志可在操作记录 → 执行任务查看。');await refresh();}
async function renderProgress(){const r=record();const job=fields[view]&&detailId&&r&&(!['gateways','workspaces'].includes(view)||detailPage==='overview')?jobs.find(j=>j.status==='running'&&j.composition?.kind===view&&j.composition?.id===selection[view]):null;$('inline-progress').hidden=!job;if(job){const box=$('progress-status');box.replaceChildren();const text=document.createElement('p');text.textContent=(actionNames[job.action]||job.action)+' · '+(states[job.status]||job.status)+' · '+taskStep(job);box.append(text);$('progress-audit-link').onclick=e=>{e.preventDefault();activeJob=job.id;showView('tasks');};}}

const refreshTimes=new Map();
function refreshDue(key,milliseconds,background){
 const now=performance.now();
 if(background&&now-(refreshTimes.get(key)??-Infinity)<milliseconds)return false;
 refreshTimes.set(key,now);
 return true;
}
async function refreshRuntime(){
 try{
  runtime=await api('/status');
  const owner=runtime.composition?.name||'';
  $('live-state').textContent=`模型服务 · ${instanceState(runtime.state)} ${owner}`;
  $('live-state').dataset.state=runtime.state;
  $('live-state').href=runtime.composition?.id?'#deployments/'+encodeURIComponent(runtime.composition.id):'#deployments';
 }catch{
  runtime={state:'unknown'};
  $('live-state').textContent='无法获取模型服务状态';
  $('live-state').dataset.state='unknown';
  $('live-state').href='#deployments';
 }
 if(view==='workspaces'&&detailPage==='trial')$('detail-content').querySelector('.trial-panel')?.dispatchEvent(new Event('runtime-update'));
 if(view==='deployments'&&!detailId)renderCards();
 renderOverview();
 updateActionAvailability();
}
async function refresh({background=false}={}){
 if(!connected||busy)return;
 busy=true;
 try{
  const tasksVisible=view==='tasks'||(view==='reports'&&Boolean(reportJob))||(Boolean(detailId)&&['models','images','deployments','gateways'].includes(view))||(view==='environment'&&Boolean(activeJob));
  const updateTasks=async()=>{
   const updated=await api('/jobs');
   if(view==='deployments'&&detailId){const relevant=rows=>rows.find(j=>j.composition?.id===detailId);if(JSON.stringify(relevant(jobs))!==JSON.stringify(relevant(updated)))comparisonUpdated=0;}
   jobs=updated;
   if(view==='reports'&&reportJob){
    const job=jobs.find(j=>j.id===reportJob);
    if(job&&job.status!=='running'){reportJob='';await Promise.all([renderReports(),checkAcceptance()]);}
   }
   if(view==='tasks'){
    const requested=location.hash.startsWith('#tasks/')?decodeURIComponent(location.hash.slice(7)):'';
    if(requested&&!jobs.some(j=>j.id===requested)){
     const historical=await api('/jobs/'+encodeURIComponent(requested)).catch(error=>{
      if(error.status===404)return null;
      throw error;
     });
     if(view!=='tasks'||location.hash!=='#tasks/'+encodeURIComponent(requested))return;
     if(historical)jobs=[historical,...jobs];
    }
    renderJobs();
    const job=jobs.find(item=>item.id===activeJob);
    if(job)await showJob(job);
   }
   await renderProgress();
  };
  await Promise.all([
   (tasksVisible||(!background&&activeJob))&&updateTasks(),
   refreshDue('status',view==='deployments'?3000:15000,background)&&refreshRuntime(),
  ]);
  if(view==='gateways'&&refreshDue('gateways',15000,background)){
   if(!detailId)await refreshGatewayList();
   if(detailId&&detailPage!=='certificates')await gatewayWorkflow(selection.gateways).catch(e=>gatewayWorkflowError(selection.gateways,e));
  }
  if(view==='inference'&&refreshDue('engine-overview',15000,background))await refreshEngineHistory();
  if(view==='reports'&&refreshDue('acceptance',15000,background))await checkAcceptance();
  if(view==='logs'&&$('log-auto').checked)await logs.refresh();
  if(view==='deployments'&&detailId){
   if(detailPage==='performance'){if(refreshDue('engine-performance',15000,background))await refreshEnginePerformance(detailId);}
   else if(Date.now()-comparisonUpdated>15000)await deploymentDetails(detailId);
  }
  if(['models','images'].includes(view)&&detailId){
   const transferring=jobs.some(job=>job.status==='running'&&job.composition?.kind===view&&job.composition?.id===detailId);
   if(refreshDue('assets',transferring?3000:15000,background))await assetStatus(view,selection[view]);
  }
  if(view==='environment'&&activeJob){
   const job=jobs.find(item=>item.id===activeJob);
   if(['prepare','repair_toolkit','verify_gpu'].includes(job?.action)){
    $('host-progress').hidden=false;
    $('host-progress').textContent=job.step+' · 完整日志请前往操作记录 → 执行任务。';
   }
  }
 }finally{busy=false;}
}
function updateActionAvailability(){
 for(const control of document.querySelectorAll('[data-instance-action]')){
  const action=control.dataset.instanceAction,owned=runtime.composition?.id===control.dataset.deployment;
  let available;
  if(action==='start')available=runtime.state==='absent';
  else if(action==='stop')available=owned&&!['absent','unconfirmed'].includes(runtime.state);
  else available=owned&&runtime.state==='running';
  control.disabled=!available;
  control.title=available?'':runtime.state==='unconfirmed'?'上次实例的进程归属待核实':'当前实例状态不支持此操作';
 }
}
function renderTaskSummaryStrip(){
 const box=$('task-summary-strip');
 if(!box)return;
 const scoped=filterJobs(jobs,{area:$('job-area').value,state:'all',query:$('job-search').value.toLowerCase()},actionNames);
 const counts={all:scoped.length,running:0,failed:0,succeeded:0,cancelled:0,interrupted:0};
 for(const job of scoped)if(job.status in counts)counts[job.status]++;
 const current=$('job-state').value;
 const items=[
  ['all','全部',counts.all,''],
  ['running','执行中',counts.running,'running'],
  ['failed','失败',counts.failed,'danger'],
  ['succeeded','成功',counts.succeeded,'ok'],
 ];
 if(counts.cancelled)items.push(['cancelled','已取消',counts.cancelled,'']);
 if(counts.interrupted)items.push(['interrupted','已中断',counts.interrupted,'danger']);
 box.replaceChildren(...items.map(([key,label,total,tone])=>{
  const btn=document.createElement('button');
  btn.type='button';
  btn.className='ops-kpi-pill';
  if(tone)btn.dataset.tone=tone;
  btn.setAttribute('aria-pressed',String(current===key));
  btn.append(label);
  const strong=document.createElement('strong');
  strong.textContent=String(total);
  btn.append(strong);
  btn.onclick=()=>{
   $('job-state').value=key;
   $('job-state').dispatchEvent(new Event('input',{bubbles:true}));
  };
  return btn;
 }));
}
function renderJobs(){
 renderTaskSummaryStrip();
 const visible=filteredJobs();
 const linked=location.hash.startsWith('#tasks/');
 if(!linked&&!visible.some(j=>j.id===activeJob))activeJob=visible[0]?.id||'';
 const filters=[ 'job-area','job-state','job-search' ].map(id=>$(id).value);
 const signature=JSON.stringify([jobs.map(j=>[j.id,j.status,j.step]),activeJob,filters]);
 if(signature===jobsSignature&&$('jobs').children.length)return;
 jobsSignature=signature;
 $('job-count').textContent=String(visible.length);
 renderTaskList({
  jobs:visible,active:activeJob,actionNames,states,formatTime,
  onPick:job=>safe(async()=>{activeJob=job.id;history.replaceState(null,'','#tasks/'+encodeURIComponent(job.id));renderJobs();await showJob(job);})(),
 });
 if(!visible.some(job=>job.id===activeJob)){
  $('task-summary').replaceChildren(emptyState(linked?'找不到这条任务':'没有可展示的任务',''));
  $('task-log').hidden=true;$('task-snapshot').hidden=true;
 }

}
function formatTime(value){if(!value)return '—';const d=new Date(typeof value==='number'?value*1000:value.includes('T')?value:value.replace(' ','T')+'Z');return Number.isNaN(d.getTime())?String(value):d.toLocaleString('zh-CN',{hour12:false});}
async function showJob(job){
 const summary=$('task-summary');
 if(summary.dataset.id!==job.id){
  summary.dataset.id=job.id;
  $('task-log').open=true;$('task-snapshot').open=false;
  $('events').textContent='';$('task-log').hidden=true;
 }
 const card=taskProgressCard(job);
 const meta=document.createElement('p');
 meta.className='run-meta';
 meta.textContent=[job.composition?.name||'服务器任务',formatTime(job.created)].join(' · ');
 card.querySelector('.heading').after(meta);
 summary.replaceChildren(card);
 const scope=job.composition, cfg=job.config||{};
 let facts=[];
 if(scope?.kind==='gateways'){
  const gateway=scope.data?.config||{};
  facts=[['域名',gateway.domain],['监听地址',gateway.bind_ip],['端口',gateway.port]].filter(([,v])=>v!=null);
 }else if(scope?.kind==='deployments'||['start','stop','restore','redeploy','verify'].includes(job.action)){
  facts=Object.keys(parameterLabels).filter(k=>k in cfg).map(k=>[parameterLabels[k],parameterValue(k,cfg[k])]);
 }
 $('task-snapshot').hidden=!facts.length;
 if(facts.length)$('task-config').replaceChildren(parameterSection(scope?.name||'实例配置',facts));
 const events=await api('/jobs/'+encodeURIComponent(job.id)+'/events?tail=true');
 if(activeJob!==job.id||view!=='tasks')return;
 $('task-log').hidden=!events.length;
 $('events').hidden=false;
 const list=$('events');
 const lines=events.map(e=>e.message);
 const signature=JSON.stringify(lines);
 if(list.dataset.signature!==signature||!list.children.length){
  list.dataset.signature=signature;
  list.replaceChildren(...lines.map(text=>{const li=document.createElement('li');li.textContent=text;return li;}));
 }

}
function bytes(n){if(n==null)return '暂无数据';return (n/1024**3).toFixed(1)+' GiB';}
function metricCard(title,value,description,percent){
 const card=document.createElement('article');card.className='host-card';
 const label=document.createElement('h4');label.textContent=title;
 const main=document.createElement('strong');main.className='metric-value';main.textContent=value;
 const note=document.createElement('p');note.className='hint';note.textContent=description;
 card.append(label,main);
 if(Number.isFinite(percent)){const bar=document.createElement('progress');bar.max=100;bar.value=Math.max(0,Math.min(100,percent));bar.setAttribute('aria-label',title+'占用比例');card.append(bar);}
 card.append(note);return card;
}
let monitorPromise;
function loadServerMonitor(){
 monitorPromise??=import('./server-monitor.js').then(({mountServerMonitor})=>mountServerMonitor({
  api,onAction:safe,formatBytes:bytes,
  isActive:()=>view==='environment',isConnected:()=>connected,
 })).catch(error=>{monitorPromise=null;throw error;});
 return monitorPromise.then(monitor=>view==='environment'&&monitor.load());
}
function dependencyCard(c,platform){
 const na=platform==='macos'&&['显卡驱动','NVIDIA Toolkit'].includes(c.name);
 const names={'系统':'操作系统','显卡驱动':'NVIDIA 显卡驱动','容器引擎':'Docker 容器引擎','NVIDIA Toolkit':'NVIDIA 容器工具','网关':'Nginx 网关','企业网关':'Nginx 网关','证书工具':'OpenSSL 证书工具'};
 const detail=c.detail||'';
 let version=detail.match(/(?:nginx\/|OpenSSL\s+|Docker\s+|version\s+)([v\d][\w.+-]*)/i)?.[1];
 if(c.name==='系统')version=platform==='macos'?'macOS':platform==='linux'?'Linux':platform;
 if(c.name==='显卡驱动')version=detail.split(',')[1]?.trim();
 const card=metricCard(names[c.name]||c.name,na?'不适用':c.status||(!c.ready?'未就绪':version||'已就绪'),na?'本地 CPU 测试不需要此组件。':c.status?detail:c.ready?'已检测到此组件。':'未安装或当前无法访问，请查看诊断详情。');
 if(na||c.ready)card.querySelector('.hint')?.remove();
 card.classList.add('dependency-card');const badge=document.createElement('span');badge.className='state '+(na?'':c.ready?'succeeded':'failed');badge.textContent=na?'无需安装':c.ready?'正常':'需检查';card.prepend(badge);
 if(!na){const details=document.createElement('details');const summary=document.createElement('summary');summary.textContent='诊断详情';const raw=document.createElement('pre');raw.textContent=detail;details.append(summary,raw);card.append(details);}return card;
}
async function fetchEnvironment(){const [services,h]=await Promise.all([api('/services'),api('/environment')]);renderServiceSettings(services);managementSettings();
 $('host-platform').textContent=h.platform==='macos'?'Mac 本地主机 · CPU 测试模式':h.executor?'宿主机执行器采样':h.containerized?'容器内采样 · 网络为容器命名空间，磁盘容量为数据目录挂载点':'当前服务器本机采样';
 $('host-checks').replaceChildren();for(const c of h.checks){if(managedServices&&['网关','企业网关'].includes(c.name))continue;$('host-checks').append(dependencyCard(c,h.platform));}
 $('host-plan').replaceChildren();for(const s of h.plan){const li=document.createElement('li');li.textContent=s;$('host-plan').append(li);}
 const canSetup=h.host_setup_enabled&&h.platform==='linux';
 for(const id of ['prepare','repair-toolkit','verify-gpu']){$(id).disabled=!canSetup;$(id).title=canSetup?'':'需要连接宿主机执行器，不能在控制台容器内安装服务器依赖。';}
 $('host-policy').textContent=canSetup?'操作对象：当前服务器宿主机。Docker 和驱动由首次初始化准备；此处只安装或修复 NVIDIA 容器工具。推理镜像和模型权重在各自页面管理；Nginx 在网关服务中部署。':'尚未连接宿主机执行器，此处操作不可用。请先安装并启动 phyxi-executor 服务。';
}
async function inspect(){if(environmentBusy)return;environmentBusy=true;const b=$('inspect');b.disabled=true;b.textContent='正在检测…';try{await Promise.all([fetchEnvironment(),loadServerMonitor()]);}finally{environmentBusy=false;b.disabled=false;b.textContent='刷新';}}
$('inspect').onclick=safe(inspect);$('prepare').onclick=safe(()=>submit('prepare'));$('repair-toolkit').onclick=safe(()=>submit('repair_toolkit'));$('verify-gpu').onclick=safe(()=>submit('verify_gpu'));
async function finishConnect(){
 document.body.classList.remove('auth-pending');
 connected=true;
 loadViewPresets();
 await Promise.all([load(),view==='environment'&&inspect()]);
 if(view==='images')await loadImageSources();
 if(view==='reports')openReports();
 if(view==='inference'){await refreshRuntime();if(view==='inference')openEngineHistory();}
 if(view==='usage')workspaceUsage($('usage-view'),api,button,catalog.workspaces||{},decodeURIComponent(location.hash.split('/')[1]||''));
 if(view==='audit')auditView().catch(e=>notice(e.message,true));
 if(view==='logs'){
  logs.configure(location.hash.slice(1).split('/')[1],location.hash.slice(1).split('/')[2]||'');
  await logs.refresh();
 }
 await refresh();
}
$('logout').onclick=safe(async()=>{if(authMode==='password'){const r=await fetch('/api/auth/logout',{method:'POST',headers:{'X-CSRF-Token':csrf}});if(!r.ok&&r.status!==401&&r.status!==403)throw Error('退出失败，请重试');}sessionStorage.removeItem('phyxi-token');connected=false;location.replace('/login');});
async function initAuth(){const r=await fetch('/api/auth/info');if(!r.ok)throw Error('无法验证登录状态，请刷新重试');const data=await r.json();authMode=data.mode;if(authMode==='password'){sessionStorage.removeItem('phyxi-token');token='';if(!data.authenticated){location.replace('/login');return;}csrf=data.csrf;}else if(!token){location.replace('/login');return;}await finishConnect();}
async function auditView(){auditRows=await api('/audit');renderAudit();}

function updateAssetSurface(){
 const modelVisibleHere=view==='models'&&!detailId;
 const imageVisibleHere=view==='images'&&!detailId;
 const showModels=modelVisibleHere&&modelMode==='discover';
 const showImages=imageVisibleHere&&imageMode==='discover';
 $('create').hidden=Boolean(detailId)||showModels||showImages;
 $('catalog-list').hidden=Boolean(detailId)||showModels||showImages;
 $('model-tabs').hidden=!modelVisibleHere;
 $('image-tabs').hidden=!imageVisibleHere;
 $('model-discovery').hidden=!showModels;
 $('image-discovery').hidden=!showImages;
 for(const [kind,mode] of [['model',modelMode],['image',imageMode]]){
  $(kind+'-discover-tab').setAttribute('aria-pressed',String(mode==='discover'));
  $(kind+'-library-tab').setAttribute('aria-pressed',String(mode==='library'));
 }
}
function modelTab(mode){modelMode=mode;sessionStorage.setItem('phyxi-model-tab',mode);render();}
$('model-discover-tab').onclick=()=>modelTab('discover');
$('storage-open').onclick=safe(async()=>{
 const settings=await api('/download-storage');
 $('download-directory').value=settings.path;
 $('disk-locations').replaceChildren(...settings.locations.map(path=>new Option(path,path)));
 $('download-directory-info').textContent='当前目标盘可用 '+bytes(settings.available_bytes);
 $('download-storage-dialog').showModal();
});
$('storage-close').onclick=()=>$('download-storage-dialog').close();
$('download-storage-form').onsubmit=async event=>{
 event.preventDefault();
 try{await api('/download-storage',{method:'PUT',body:JSON.stringify({path:$('download-directory').value.trim()})});
 $('download-storage-dialog').close();notice('已保存模型下载目录');}catch(error){$('download-directory-info').textContent=error.message;}
};
$('model-library-tab').onclick=()=>modelTab('library');
function renderModelMarket(){
 renderModels({
  presets:presets.models,records:catalog.models||{},formatBytes:bytes,
  onOpen:id=>showView('models/'+encodeURIComponent(id)),
  onChoose:preset=>safe(()=>runEditor('chooseModelPreset',preset))(),
  onCustom:safe(()=>runEditor('customModel')),onImport:safe(()=>edit(undefined,'local')),
 });
}

function imageVersionLabel(reference){for(const p of presets.images){const version=p.versions?.find(v=>v.reference===reference||v.tag_reference===reference);if(version)return version.version;}return '自定义镜像';}
function imageTab(mode){imageMode=mode;sessionStorage.setItem('phyxi-image-tab',mode);render();}
$('image-discover-tab').onclick=()=>imageTab('discover');
$('image-library-tab').onclick=()=>imageTab('library');
function renderImageMarket(){
 renderImages({
  presets:presets.images,records:catalog.images||{},
  onOpen:id=>showView('images/'+encodeURIComponent(id)),
  onChoose:(preset,version)=>safe(()=>runEditor('chooseImagePreset',preset,version))(),
  onSettings:safe(openImageSettings),onDetect:safe(()=>edit(undefined,'local')),onCustom:safe(()=>runEditor('customImage')),
 });
}
function copyInlineButton(text,label='复制'){
 const btn=document.createElement('button');
 btn.type='button';btn.className='quiet copy-btn';btn.textContent=label;
 btn.onclick=async()=>{
  try{
   await navigator.clipboard.writeText(String(text));
   btn.dataset.copied='true';btn.textContent='已复制';
   setTimeout(()=>{if(btn.isConnected){delete btn.dataset.copied;btn.textContent=label;}},1800);
  }catch{notice('复制失败，请手动选中复制',true);}
 };
 return btn;
}
function deploymentsUsing(field,id){
 return Object.entries(catalog.deployments||{}).filter(([,dep])=>dep.data[field]===id);
}
function linkedDeploymentsCard(field,id,resourceLabel){
 const card=document.createElement('section');card.className='parameter-section detail-side-card';
 const h=document.createElement('h3');
 const linked=deploymentsUsing(field,id);
 h.textContent='关联的部署实例';
 const count=document.createElement('span');count.className='count-badge';count.textContent=String(linked.length);
 h.append(count);
 card.append(h);
 if(linked.length){
  const list=document.createElement('div');list.className='detail-link-list';
  for(const [depId,dep] of linked){
   const badge=deploymentBadge(depId);
   const a=document.createElement('a');a.className='detail-link-row';a.href='#deployments/'+encodeURIComponent(depId);
   const main=document.createElement('div');
   const strong=document.createElement('strong');strong.textContent=dep.name;
   const sub=document.createElement('small');sub.textContent=summary('deployments',dep.data);
   main.append(strong,sub);
   const st=document.createElement('span');st.className='resource-state';st.dataset.state=badge.value;st.textContent=badge.label;
   a.append(main,st);list.append(a);
  }
  card.append(list);
 }else{
  const p=document.createElement('p');p.className='detail-empty-hint';
  p.textContent=`尚未有部署实例引用此${resourceLabel}。`;
  const cta=document.createElement('a');cta.className='detail-inline-cta';cta.href='#deployments';cta.textContent='前往部署实例使用 →';
  card.append(p,cta);
 }
 return card;
}
function guideStepsCard(titleText,steps){
 const card=document.createElement('section');card.className='parameter-section detail-guide-card';
 const h=document.createElement('h3');h.textContent=titleText;card.append(h);
 const ol=document.createElement('ol');ol.className='detail-guide-steps';
 steps.forEach(([label,desc,done,cta],idx)=>{
  const li=document.createElement('li');li.dataset.done=String(Boolean(done));
  const num=document.createElement('span');num.className='detail-guide-num';num.setAttribute('aria-hidden','true');num.textContent=done?'✓':String(idx+1);
  const body=document.createElement('div');
  const strong=document.createElement('strong');strong.textContent=label;
  const p=document.createElement('p');p.textContent=desc;
  body.append(strong,p);
  if(cta){
   const link=document.createElement('a');link.className='detail-inline-cta';link.href=cta.href;link.textContent=cta.label;
   body.append(link);
  }
  li.append(num,body);ol.append(li);
 });
 card.append(ol);
 return card;
}
async function assetStatus(kind,id){
 const result=await api(`/${kind}/${id}/status`);if(view!==kind||detailId!==id)return;
 const downloading=jobs.some(j=>j.status==='running'&&j.composition?.kind===kind&&j.composition?.id===id&&['pull_image','download'].includes(j.action));
 const ready=kind==='images'?result.available:result.ready;
 const recordObj=catalog[kind]?.[id];
 const downloadable=kind==='images'?!recordObj?.data.reference?.startsWith('sha256:'):Boolean(recordObj?.data.source);
 const detail=kind==='images'
  ?(ready?`服务器已检测到可用镜像 · 架构 ${result.architecture||'未知'} · ${bytes(result.size_bytes)}`:'服务器未找到该镜像，请点击右侧按钮下载或在本服务器手动 docker pull。')
  :(result.detail||(ready?'服务器权重文件已就绪，可用于创建或启动部署实例。':'服务器尚未准备该权重文件。'));
 const wasExpanded=$('asset-readiness').querySelector('details')?.open;
 const hero=document.createElement('section');
 hero.className='detail-hero';
 hero.dataset.tone=ready?'ok':downloading?'running':'warn';
 const left=document.createElement('div');left.className='detail-hero-main';
 const eyebrow=document.createElement('span');eyebrow.className='detail-hero-eyebrow';
 eyebrow.textContent=kind==='images'?'推理引擎镜像准备状态':'模型权重准备状态';
 const statusRow=document.createElement('div');statusRow.className='detail-hero-title-row';
 const pill=document.createElement('span');pill.className='detail-status-pill';pill.dataset.tone=hero.dataset.tone;
 pill.textContent=ready?'已准备':downloading?'下载中':'未准备';
 const headline=document.createElement('strong');headline.className='detail-hero-headline';
 headline.textContent=ready?(kind==='images'?'镜像已就绪，可关联部署':'权重已就绪，可直接部署'):downloading?'正在拉取资源到服务器…':(kind==='images'?'尚未在服务器检测到此镜像':'尚未准备权重文件');
 statusRow.append(pill,headline);
 const desc=document.createElement('p');desc.className='detail-hero-desc';
 desc.textContent=downloading?'资源准备中，下方或「操作记录 → 执行任务」可查看实时进度。':detail;
 left.append(eyebrow,statusRow,desc);

 const right=document.createElement('div');right.className='detail-hero-cta';
 const linked=deploymentsUsing(kind==='images'?'image':'model',id);
 if(ready){
  const jump=document.createElement('a');jump.className='detail-hero-action primary-link';
  if(linked.length){
   jump.href='#deployments/'+encodeURIComponent(linked[0][0]);
   jump.textContent='前往关联部署 · '+linked[0][1].name+' →';
  }else{
   jump.href='#deployments';
   jump.textContent='前往部署实例使用 →';
  }
  right.append(jump);
 }else if(!downloading&&downloadable){
  const dl=button(kind==='images'?'下载推理引擎镜像':'下载权重',()=>submit(kind==='images'?'pull_image':'download',kind,id));
  dl.className='primary';
  right.append(dl);
 }
 hero.append(left,right);
 const nodes=[hero];
 if(kind==='images'&&ready){
  const d=document.createElement('details');d.className='detail-sub-disclosure';d.open=!!wasExpanded;
  const title=document.createElement('summary');title.textContent='查看本地镜像 ID 与实际来源';
  const p=document.createElement('p');p.className='hint';
  p.textContent='实际下载地址：'+(result.effective_reference||'未知')+'；服务器本地镜像 ID：'+(result.id||'未知')+'。由部署服务器 Docker 自动读取，部署时固定此版本。';
  d.append(title,p);nodes.push(d);
 }
 $('asset-readiness').replaceChildren(...nodes);
}


function workspaceRequests(id){showView('logs/calls/'+encodeURIComponent(id));}

const parameterLabels={model_name:'API 服务模型名',engine:'推理引擎',model_path:'服务器权重路径',image:'本地镜像 ID',max_model_len:'上下文长度',max_num_seqs:'最大并发序列',gpu_memory_utilization:'显存使用比例',gpu_uuids:'分配的 GPU UUID',tensor_parallel:'张量并行数',port:'模型 API 端口',tool_parser:'工具调用解析器',reasoning_parser:'思考解析器',verify_code:'代码修复验收',verify_tools:'工具调用验收',verify_images:'图片理解验收',source:'模型下载来源',vllm:'vLLM 高级与扩展参数'};
function parameterValue(key,value){if(value==null||value==='')return '未设置';if(key==='engine')return engineName(value);if(typeof value==='boolean')return value?'启用':'关闭';if(typeof value==='object'&&!Array.isArray(value)&&key!=='source')return JSON.stringify(value);if(key==='gpu_memory_utilization')return Math.round(value*100)+'%';if(Array.isArray(value))return value.length?value.join('、'):'未分配';if(key==='source')return value.repo?(value.repo+' · '+(value.revision||'未指定版本')):'服务器已有文件';return String(value);}
function parameterSection(title,rows){const section=document.createElement('section');section.className='parameter-section';const h=document.createElement('h3');h.textContent=title;const dl=document.createElement('dl');for(const [label,value]of rows){const pair=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;pair.append(dt,dd);dl.append(pair);}section.append(h,dl);return section;}
let overviewFetch=0, overviewSamples=[];
function openEngineHistory(){
 const select=$('engine-instance'),chosen=select.value;
 select.replaceChildren(...Object.entries(catalog.deployments||{}).map(([id,record])=>new Option(record.name,id)));
 const preferred=chosen||runtime.composition?.id;
 if(preferred&&catalog.deployments?.[preferred])select.value=preferred;
 refreshEngineHistory(true);
}
async function refreshEngineHistory(changed=false){
 const id=$('engine-instance').value,minutes=$('engine-window').value;
 const box=$('engine-history'),seq=++overviewFetch;
 if(changed){overviewSamples=[];box.textContent=id?'正在读取性能数据…':'尚无部署实例';}
 if(!id)return;
 const current=()=>view==='inference'&&seq===overviewFetch&&id===$('engine-instance').value;
 try{
  const params=new URLSearchParams();
  if(minutes!=='60')params.set('minutes',minutes);
  const since=minutes>=360?overviewSamples.at(-1)?.unix:null;
  if(since!=null)params.set('since',since);
  const data=await api('/deployments/'+encodeURIComponent(id)+'/performance'+(params.size?'?'+params:''));
  if(!current())return;
  overviewSamples=since==null?data.samples:overviewSamples.filter(row=>row.unix>=data.window_start&&row.unix<since).concat(data.samples);
  const config=catalog.deployments[id].data;
  const model=config.model_name||catalog.models?.[config.model]?.data.model_name||catalog.deployments[id].name;
  renderEnginePerformance(box,{...data,samples:overviewSamples},model,"#deployments/"+encodeURIComponent(id));

 }catch(e){if(current())box.textContent=e.message;}
}
$('engine-instance').onchange=$('engine-window').onchange=()=>refreshEngineHistory(true);
let engineFetch=0;
async function refreshEnginePerformance(id){
 const seq=++engineFetch,box=$('detail-content');
 const current=()=>seq===engineFetch&&view==='deployments'&&detailPage==='performance'&&id===detailId;
 try{const data=await api('/deployments/'+encodeURIComponent(id)+'/performance');if(current())renderEnginePerformance(box,data);}
 catch(e){if(current())box.textContent=e.message;}
}
async function deploymentDetails(id){
 const external=catalog.deployments?.[id]?.data;
 if(external?.mode==='external'){
  comparisonUpdated=Date.now();
  let message;
  try{const result=await api('/native-inference/'+external.port+'/models');message=result.models.includes(external.model_name)?'模型可用':'服务未列出此模型';}
  catch(error){message='无法连接：'+error.message;}
  if(view==='deployments'&&detailId===id)$('asset-readiness').replaceChildren(metricCard('已有推理服务',message,`http://127.0.0.1:${external.port}/v1 · 由原管理方负责启停`));
  return;
 }
const v=await api(`/deployments/${id}/comparison`);if(view!=='deployments'||detailId!==id)return;comparisonUpdated=Date.now();const box=$('asset-readiness');const expanded=box.querySelector('details.deploy-full-config')?.open;box.replaceChildren();const d=v.draft,a=v.running,r=catalog.deployments?.[id];const current=a||d||r?.data||{};
const recent=jobs.find(j=>j.composition?.kind==='deployments'&&j.composition.id===id&&['start','redeploy','restore','stop'].includes(j.action));
const stopping=recent?.action==='stop'&&recent.status==='running';
const isRunning=Boolean(a&&v.runtime_state==='running'&&!stopping);
const state=stopping?'正在停止':a?instanceState(v.runtime_state):recent?.status==='failed'?'操作失败':recent?.action==='stop'&&recent.status==='succeeded'?'已停止':'未运行';
const apiDetail=v.health?.available?'模型接口健康可用':v.health?.available===false?'模型接口暂不可用 · '+v.health.detail:null;
const method=current.engine==='llama_cpu'?'本机 llama.cpp':(current.native_binary||(!a&&r?.data.mode==='native'))?'本机 vLLM':'Docker 容器';
const resourceText=current.engine==='llama_cpu'?'CPU':method==='本机 vLLM'&&!current.gpu_uuids?.length?'由 vLLM 选择':(current.gpu_uuids?.length||0)+' 张 GPU';
const portVal=current.port||r?.data.port;
const modelId=r?.data.model,imageId=r?.data.image,runtimeId=r?.data.runtime;
const linkedWorkspaces=Object.entries(catalog.workspaces||{}).filter(([,w])=>(w.data.deployment||catalog.gateways?.[w.data.gateway]?.data.deployment)===id);
const linkedGateways=Object.entries(catalog.gateways||{}).filter(([,g])=>g.data.deployment===id);

// 1. Hero Service Status & Quick Spec Banner
const hero=document.createElement('section');hero.className='detail-hero';
hero.dataset.tone=isRunning?'ok':(stopping||v.runtime_state==='starting')?'running':(v.preparation_error||recent?.status==='failed'||v.runtime_state==='dead')?'error':'neutral';
const heroMain=document.createElement('div');heroMain.className='detail-hero-main';
const statusRow=document.createElement('div');statusRow.className='detail-hero-title-row';
const statusPill=document.createElement('span');statusPill.className='detail-status-pill';statusPill.dataset.tone=hero.dataset.tone;statusPill.textContent=state;
const headline=document.createElement('strong');headline.className='detail-hero-headline';
headline.textContent=isRunning?(apiDetail||'模型服务正在运行中'):stopping?'正在停止模型服务…':v.preparation_error?'配置组合存在阻塞项，请先处理':(a?'实例状态：'+state:'模型尚未启动，点击上方「启动模型服务」即可上线');
statusRow.append(statusPill,headline);
const heroDesc=document.createElement('p');heroDesc.className='detail-hero-desc';
heroDesc.textContent=isRunning
 ?(linkedWorkspaces.length?`已关联 ${linkedWorkspaces.length} 个 API 项目，可直接前往模型试跑或查看实时性能。`:'服务已就绪，下一步可在「网关」或「模型 API 接入」中将此模型开放给团队。')
 :(v.preparation_error||`将通过 ${method} 在端口 :${portVal||'—'} 提供 OpenAI 兼容推理接口。`);
heroMain.append(statusRow,heroDesc);
if(portVal){
 const ep=document.createElement('div');ep.className='detail-endpoint-chip';
 const epLabel=document.createElement('span');epLabel.textContent='本机推理接口';
 const epCode=document.createElement('code');epCode.textContent=`http://127.0.0.1:${portVal}/v1`;
 ep.append(epLabel,epCode,copyInlineButton(epCode.textContent,'复制'));
 heroMain.append(ep);
}
const heroSpecs=document.createElement('dl');heroSpecs.className='detail-hero-specs';
for(const [k,val] of [
 ['启动方式',method],
 ['计算资源',resourceText],
 ['上下文长度',current.max_model_len?current.max_model_len+' tokens':'—'],
]){
 const item=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
 dt.textContent=k;dd.textContent=val;item.append(dt,dd);heroSpecs.append(item);
}
hero.append(heroMain,heroSpecs);
box.append(hero);

if(v.preparation_error){const issue=document.createElement('p');issue.className='check-feedback check-failed';issue.textContent=v.preparation_error;box.append(issue);}
if(v.can_restore){
 const restoreBar=document.createElement('div');restoreBar.className='detail-restore-bar';
 restoreBar.append(button('恢复上一版',()=>submit('restore','deployments',id)));
 box.append(restoreBar);
}

// 2. Two-column Bento Workspace
const bento=document.createElement('div');bento.className='detail-bento';
const mainCol=document.createElement('div');mainCol.className='detail-bento-main';
const sideCol=document.createElement('div');sideCol.className='detail-bento-side';

// Main Card A: Linked Architecture Components
const archCard=document.createElement('section');archCard.className='parameter-section';
const archH=document.createElement('h3');archH.textContent='实例组成与关联资源';archCard.append(archH);
const archList=document.createElement('div');archList.className='detail-link-list';
const addArchRow=(tag,titleText,subText,href)=>{
 const row=href?document.createElement('a'):document.createElement('div');
 row.className='detail-link-row';if(href)row.href=href;
 const left=document.createElement('div');
 const k=document.createElement('span');k.className='detail-link-tag';k.textContent=tag;
 const strong=document.createElement('strong');strong.textContent=titleText;
 const small=document.createElement('small');small.textContent=subText;
 left.append(k,strong,small);row.append(left);
 if(href){const chev=document.createElement('span');chev.className='detail-link-chev';chev.setAttribute('aria-hidden','true');chev.textContent='›';row.append(chev);}
 archList.append(row);
};
addArchRow('模型权重',name('models',modelId),d?.model_name||catalog.models?.[modelId]?.data.model_name||'点击查看权重详情',modelId?'#models/'+encodeURIComponent(modelId):'');
if(method==='Docker 容器')addArchRow('推理镜像',name('images',imageId),imageId?summary('images',catalog.images[imageId].data):'未选择镜像',imageId?'#images/'+encodeURIComponent(imageId):'');
addArchRow('推理参数',name('runtimes',runtimeId),runtimeId?summary('runtimes',catalog.runtimes[runtimeId].data):'未选择参数方案',runtimeId?'#runtimes/'+encodeURIComponent(runtimeId):'');
if(linkedWorkspaces.length){
 for(const [wid,w] of linkedWorkspaces){
  addArchRow('API 项目',w.name,'已接入开放 · 点击进入团队/文档/试跑','#workspaces/'+encodeURIComponent(wid));
 }
}else if(linkedGateways.length){
 for(const [gid,g] of linkedGateways){
  addArchRow('关联网关',g.name,`https://${g.data.config.domain}:${g.data.config.port}`,'#gateways/'+encodeURIComponent(gid));
 }
}else{
 addArchRow('对外开放','尚未关联 API 项目','点击前往「模型 API 接入」为团队分配密钥与接口文档','#workspaces');
}
archCard.append(archList);
mainCol.append(archCard);

// Main Card B: Pending Changes (Only show prominently when there are actual diffs!)
if(a&&v.changes.length){
 const changes=document.createElement('section');changes.className='parameter-section detail-diff-card';
 const heading=document.createElement('h3');heading.textContent=`待应用变更（${v.changes.length} 项）`;changes.append(heading);
 const note=document.createElement('p');note.className='hint';note.textContent='以下草稿参数与当前运行中的实例不同，点击顶部「重新部署」后生效。';changes.append(note);
 const table=document.createElement('table');table.className='parameter-table diff-table';
 const header=table.createTHead().insertRow();for(const label of ['参数','当前运行值','待应用值']){const th=document.createElement('th');th.textContent=label;header.append(th);}
 const body=table.createTBody();
 for(const c of v.changes){
  const row=body.insertRow();
  row.insertCell().textContent=parameterLabels[c.field]||c.field;
  const oldCell=row.insertCell(),oldPill=document.createElement('span');oldPill.className='diff-old';oldPill.textContent=parameterValue(c.field,c.running);oldCell.append(oldPill);
  const newCell=row.insertCell(),newPill=document.createElement('span');newPill.className='diff-new';newPill.textContent=parameterValue(c.field,c.draft);newCell.append(newPill);
 }
 changes.append(table);mainCol.append(changes);
}

// Main Card C: Collapsible Full Config
const groups=document.createElement('div');groups.className='parameter-grid';
if(d){
 const rows=keys=>keys.map(k=>[k==='gpu_memory_utilization'&&d.engine==='lmdeploy'?'KV 缓存占空闲显存比例':parameterLabels[k],parameterValue(k,d[k])]);
 groups.append(parameterSection('服务与模型',rows(['model_name','model_path','port'])));
 groups.append(parameterSection('推理参数',rows(['max_model_len','max_num_seqs',...(d.engine==='llama_cpu'?[]:['gpu_memory_utilization','tensor_parallel','gpu_uuids'])])));
 if(d.engine==='vllm'&&vllmRows(d.vllm,presets.vllm_parameters||[]).length)groups.append(parameterSection('vLLM 高级与扩展参数',vllmRows(d.vllm,presets.vllm_parameters||[])));
 groups.append(parameterSection('解析与验收',rows(['tool_parser','reasoning_parser','verify_code','verify_tools','verify_images'])));
}
const details=document.createElement('details');details.className='parameter-section deploy-full-config';details.open=!!expanded;
const title=document.createElement('summary');title.textContent='查看完整部署参数与运行快照';
details.append(title,groups);
if(d?.image)details.append(parameterSection('待部署镜像',[['本地镜像 ID',d.image]]));
if(a)details.append(parameterSection('当前运行快照',Object.keys(parameterLabels).filter(k=>k in a).map(k=>[parameterLabels[k],parameterValue(k,a[k])])));
mainCol.append(details);

// Side Card A: Guided Workflow Checklist
sideCol.append(guideStepsCard('使用流程指引',[
 ['确认权重与参数',`已绑定「${name('models',modelId)}」与「${name('runtimes',runtimeId)}」`,Boolean(modelId&&runtimeId&&!v.preparation_error)],
 ['启动模型服务',isRunning?'实例正在运行，可实时查看推理性能指标':'点击顶部「启动模型服务」加载模型并监听端口',isRunning,isRunning?{href:'#deployments/'+encodeURIComponent(id)+'/performance',label:'查看实例性能 →'}:null],
 ['开放 API 与试跑',linkedWorkspaces.length?`已接入「${linkedWorkspaces[0][1].name}」，可前往对话试跑或复制调用代码`:'在「模型 API 接入」中新建项目，为团队发放密钥与文档',Boolean(linkedWorkspaces.length),linkedWorkspaces.length?{href:'#workspaces/'+encodeURIComponent(linkedWorkspaces[0][0])+'/trial',label:'前往模型试跑 →'}:{href:'#workspaces',label:'前往模型 API 接入 →'}],
]));

// Side Card B: Recent Activity
if(recent){
 const actCard=document.createElement('section');actCard.className='parameter-section detail-side-card';
 const ah=document.createElement('h3');ah.textContent='最近操作记录';actCard.append(ah);
 const actRow=document.createElement('div');actRow.className='detail-activity-row';
 const actTitle=document.createElement('strong');actTitle.textContent=actionNames[recent.action]||recent.action;
 const actBadge=document.createElement('span');actBadge.className='state '+recent.status;actBadge.textContent=states[recent.status]||recent.status;
 actRow.append(actTitle,actBadge);
 const actStep=document.createElement('p');actStep.className='detail-empty-hint';actStep.textContent=taskStep(recent)+' · '+formatTime(recent.created);
 const logBtn=button('任务日志',()=>{activeJob=recent.id;showView('tasks');});logBtn.className='quiet';
 actCard.append(actRow,actStep,logBtn);
 sideCol.append(actCard);
}

bento.append(mainCol,sideCol);
box.append(bento);
return v;}

async function checkDeployment(id,trigger){if(trigger.disabled)return;trigger.disabled=true;trigger.textContent='正在检查…';const result=$('deployment-check-result');result.hidden=false;result.className='check-feedback';result.textContent='正在检查配置组合并对比运行快照…';try{const v=await deploymentDetails(id);if(!v||view!=='deployments'||detailId!==id)return;result.className='check-feedback '+(v.preparation_error?'check-failed':'check-passed');result.textContent=v.preparation_error?'检查未通过：'+v.preparation_error:!v.running?'配置组合检查完成：当前无运行实例。启动时仍会检查权重、GPU 和服务健康。':v.changes.length?`检查完成：发现 ${v.changes.length} 项未应用变更，请查看下方“待应用变更”表格。`:'检查完成：当前草稿与运行配置一致。';result.scrollIntoView({behavior:'smooth',block:'nearest'});}catch(e){if(view==='deployments'&&detailId===id){result.className='check-feedback check-failed';result.textContent='检查失败：'+e.message;}}finally{trigger.disabled=false;trigger.textContent='检查配置组合与变更';}}

function dataTable(headers,rows){const table=document.createElement('table');table.className='parameter-table';const head=table.createTHead().insertRow();for(const title of headers){const th=document.createElement('th');th.textContent=title;head.append(th);}const body=table.createTBody();for(const values of rows){const row=body.insertRow();for(const value of values)row.insertCell().textContent=String(value??'—');}return table;}
$('refresh-reports').onclick=safe(()=>Promise.all([checkAcceptance(),renderReports()]));
async function renderReports(){
 const box=$('reports'),trigger=$('refresh-reports');trigger.disabled=true;box.replaceChildren(emptyState('正在读取验收记录',''));
 try{
  const data=await api('/reports');if(view!=='reports')return;box.replaceChildren();
  const report=data.verification;
  if(report&&Object.keys(report).length){
   const card=document.createElement('section');card.className='panel report-card';
   const head=document.createElement('div');head.className='heading';
   const h=document.createElement('h2');h.textContent='最近一次验收';
   const badge=document.createElement('span');badge.className='state '+(report.passed?'succeeded':'failed');badge.textContent=report.passed?'验收通过':'验收未通过';
   head.append(h,badge);
   card.append(head,parameterSection('验收对象',[['服务模型',report.model_config?.model_name||'未记录'],['入口',report.via_gateway?'网关':'模型接口'],['耗时',report.elapsed_ms!=null?report.elapsed_ms+' ms':'未记录']]));
   if(report.error){const p=document.createElement('p');p.className='check-feedback check-failed';p.textContent=report.error;card.append(p);}
   if(report.cases?.length){
    const passedCount=report.cases.filter(c=>c.passed).length,totalCount=report.cases.length;
    const summaryBar=document.createElement('div');summaryBar.className='report-pass-summary';
    const summaryText=document.createElement('span');summaryText.textContent=`用例通过率：${passedCount} / ${totalCount} (${Math.round(passedCount/totalCount*100)}%)`;
    const bar=document.createElement('progress');bar.max=totalCount;bar.value=passedCount;bar.dataset.state=passedCount===totalCount?'ok':'failed';bar.setAttribute('aria-label','验收通过率');
    summaryBar.append(summaryText,bar);card.append(summaryBar);
    const tbl=document.createElement('table');tbl.className='parameter-table report-cases-table';
    const thRow=tbl.createTHead().insertRow();for(const t of ['验收项目','结果']){const th=document.createElement('th');th.textContent=t;thRow.append(th);}
    const tb=tbl.createTBody();
    for(const c of report.cases){
     const tr=tb.insertRow();tr.insertCell().textContent=c.name;
     const pill=document.createElement('span');pill.className='state '+(c.passed?'succeeded':'failed');pill.textContent=c.passed?'✓ 通过':'✕ 未通过';
     tr.insertCell().append(pill);
    }
    card.append(tbl);
   }
   box.append(card);
  }else box.append(emptyState('暂无验收结果','选择验收对象后运行验收。'));
  const releases=Array.isArray(data.releases)?data.releases:[];
  const panel=document.createElement('section');panel.className='panel section';
  const h=document.createElement('h2');h.textContent='发布历史';panel.append(h);
  if(!releases.length)panel.append(emptyState('尚无发布版本','通过网关验收后可记录发布版本。'));
  for(const release of releases){
   const details=document.createElement('details');details.className='release-card';
   const title=document.createElement('summary');title.className='release-summary';
   const nameSpan=document.createElement('strong');nameSpan.textContent=release.model?.model_name||'模型服务';
   const domainPill=document.createElement('span');domainPill.className='release-pill';domainPill.textContent=release.gateway?.domain||'网关';
   const timeSpan=document.createElement('small');timeSpan.textContent=formatTime(release.created_unix);
   title.append(nameSpan,domainPill,timeSpan);
   details.append(title,parameterSection('发布信息',[['网关',release.gateway?.domain||'未记录'],['配置对象',release.composition?.name||'未记录'],['材料目录',release.export_directory||'未记录'],['记录 ID',release.id]]));
   panel.append(details);
  }
  box.append(panel);
 }catch(e){box.replaceChildren(emptyState('无法读取验收记录',e.message+'；请点击“刷新记录”重试。'));}
 finally{trigger.disabled=false;}
}

function renderServiceSettings(s){managedServices=!!s.managed;$('managed-services').hidden=!s.managed;if(!s.managed)return;const ready=s.components.length>0&&s.components.every(c=>c.state==='running');const absent=s.components.every(c=>c.state==='absent');$('access-ready-state').textContent=ready?'访问服务已准备 · 业务入口需单独启用':absent?'尚未准备':'需要恢复或检查访问服务';$('services-start').textContent=ready?'检查 / 恢复服务':absent?'准备网关服务':'恢复网关服务';$('service-status').replaceChildren(...s.components.map(c=>metricCard(c.name,instanceState(c.state),c.detail||('容器 · '+c.container))));}
$('services-start').onclick=safe(()=>submit('services_start'));$('services-stop').onclick=safe(()=>submit('services_stop'));



let defaultGatewayImage='';
async function loadImageSources(fill=false){const sequence=++imageSourceLoadSequence;const data=await api('/image-sources');if(sequence!==imageSourceLoadSequence)return;defaultGatewayImage=data.default_gateway_image;if(fill){$('image-source-mode').value=data.config.mode;$('image-source-prefix').value=data.config.mirror_prefix;$('gateway-image-reference').value=data.config.gateway_image;$('gateway-image-mode').value=data.config.gateway_image===defaultGatewayImage?'default':'custom';imageSourceMode();gatewayImageMode();}$('image-settings').textContent='下载来源：'+({default:'DaoCloud 镜像',enterprise:'镜像仓库',direct:'原始地址'}[data.config.mode]||data.config.mode)+' · 设置';}

function imageSourceMode(){$('image-prefix-field').hidden=$('image-source-mode').value!=='enterprise';$('image-source-prefix').required=$('image-source-mode').value==='enterprise';}
function gatewayImageMode(){const custom=$('gateway-image-mode').value==='custom';$('gateway-image-field').hidden=!custom;$('gateway-image-reference').required=custom;}
$('image-source-mode').onchange=imageSourceMode;$('gateway-image-mode').onchange=gatewayImageMode;
$('image-sources-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button[type=submit]');b.disabled=true;const result=$('image-source-result');result.textContent='正在保存…';try{if(!defaultGatewayImage)throw Error('设置尚未加载完成，请刷新页面后重试');await api('/image-sources',{method:'PUT',body:JSON.stringify({mode:$('image-source-mode').value,mirror_prefix:$('image-source-prefix').value.trim(),gateway_image:$('gateway-image-mode').value==='default'?defaultGatewayImage:$('gateway-image-reference').value.trim()})});result.textContent='已保存，后续下载使用此设置。';await loadImageSources();if(record())await assetStatus('images',selection.images);}catch(error){result.textContent=error.message;}finally{b.disabled=false;}};

function gatewayStartBlock(s){
 if(s.busy)return '任务执行中，请等待完成';
 if(!s.certificate_ready)return s.impact?.title||'请先配置有效证书';

 if(s.other_running)return '请先停止正在运行的网关';
 if(s.deployment&&s.model_error)return '模型状态未知，请检查服务器';
 if(s.deployment&&!s.model_ready)return '请先启动关联模型';
 if(!s.services_ready)return '请先准备网关服务';
 return '';
}
async function refreshGatewayList(){
 if(gatewayListLoading||view!=='gateways'||detailId)return;
 gatewayListLoading=true;
 const rows=Array.from($('records').querySelectorAll('[data-gateway-id]'));
 try{await Promise.all(Array.from({length:Math.min(3,rows.length)},async()=>{
 while(rows.length){const row=rows.shift(),id=row.dataset.gatewayId;const state=row.querySelector('.gateway-list-state');
 try{const s=await api(`/gateways/${id}/readiness`);if(!row.isConnected||view!=='gateways'||detailId)continue;const signature=JSON.stringify(s);if(row.dataset.stateSignature===signature)continue;row.dataset.stateSignature=signature;
 const status=document.createElement('strong');status.className='state '+(s.running?'succeeded':'');status.textContent=s.running?'运行中':'未启动';
 const hint=document.createElement('small');hint.className='gateway-list-hint';const blocked=gatewayStartBlock(s);hint.textContent=s.busy?'任务执行中':s.running?(s.impact?.title||(s.changed?'有新配置尚未生效':'配置已生效')):blocked||'可以启动';state.replaceChildren(status,hint);
 }catch(error){if(!row.isConnected)continue;delete row.dataset.stateSignature;state.textContent='状态未知';}
 }
 }));}finally{gatewayListLoading=false;}
}
function gatewayWorkflowError(id,error){if(view!=='gateways'||selection.gateways!==id)return;gatewayWorkflowSignature='';if(detailPage==='certificates')return;const root=$('gateway-workflow');root.hidden=false;root.replaceChildren(emptyState('无法读取网关状态',error.message));$('selected-actions').replaceChildren(button('重新检查',()=>gatewayWorkflow(id)),button('编辑入口配置',()=>edit(id)));}
async function gatewayWorkflow(id){
 const sequence=++gatewayWorkflowSequence;
 const s=await api(`/gateways/${id}/readiness`);
 if(sequence!==gatewayWorkflowSequence||view!=='gateways'||selection.gateways!==id||!detailId||detailPage==='certificates')return;
 const root=$('gateway-workflow');root.hidden=false;
 const signature=JSON.stringify([id,detailPage,s]);if(signature===gatewayWorkflowSignature&&root.children.length&&$('selected-actions').children.length)return;gatewayWorkflowSignature=signature;
 const header=$('selected-actions');header.replaceChildren(button('编辑入口配置',()=>edit(id)));
 const toggle=button(s.running?'停止网关':'启动网关',()=>submit(s.running?'gateway_stop':'gateway_start','gateways',id));
 const blocked=s.running?(s.busy?'有任务正在执行':''):gatewayStartBlock(s);
 toggle.disabled=Boolean(blocked);toggle.title=blocked;toggle.className=s.running?'quiet danger':'primary';header.prepend(toggle);
 const stepper=document.createElement('ol');stepper.className='gateway-stepper';stepper.setAttribute('aria-label','网关上线步骤');
 const stepStates=[
  ['配置证书',Boolean(s.certificate_ready)],
  ['模型就绪',!s.deployment||Boolean(s.model_ready)],
  ['准备网关服务',Boolean(s.services_ready)],
  ['启动并生效',Boolean(s.running&&!s.changed)],
 ];
 let activeFound=false;
 stepStates.forEach(([stepLabel,done],idx)=>{
  const li=document.createElement('li');
  const statusKey=done?'done':!activeFound?(activeFound=true,'active'):'todo';
  li.dataset.step=statusKey;
  const num=document.createElement('span');num.className='gateway-step-num';num.setAttribute('aria-hidden','true');num.textContent=done?'✓':String(idx+1);
  const txt=document.createElement('span');txt.textContent=stepLabel;
  li.append(num,txt);stepper.append(li);
 });
 const cards=document.createElement('div');cards.className='gateway-status-grid';
 for(const [label,value,tone] of [
  ['证书',s.certificate_ready?(s.self_signed?'本地测试证书':'校验通过'):'待配置',s.certificate_ready?'ok':'warn'],
  ['关联模型',!s.deployment?'由 API 项目指定':s.model_error?'状态未知':s.model_ready?'运行中':'未运行',!s.deployment?'neutral':s.model_error?'error':s.model_ready?'ok':'warn'],
  ['网关',s.running?'运行中':'未启动',s.running?'ok':'neutral'],
  ['配置',s.running?(s.changed?'有新配置尚未生效':'已生效'):'等待启用',s.running?(s.changed?'warn':'ok'):'neutral'],
 ]){const card=document.createElement('div');card.dataset.tone=tone;const title=document.createElement('small');title.textContent=label;const strong=document.createElement('strong');strong.textContent=value;card.append(title,strong);cards.append(card);}
 let title,description,label,action;
 if(s.busy){title='正在执行任务';description='任务结束后会自动更新状态。';}
 else if(!s.certificate_ready){title=s.impact?.kind==='certificate_reissue'?'需要重新签发证书':'先配置证书';description=s.impact?.certificate_message||s.certificate_error||'可导入 Let’s Encrypt 签发的证书，或使用已有 CA。';label=s.impact?.kind==='certificate_reissue'?'重新申请 / 导入证书':'配置证书';action=()=>certificates.open(id);}
 else if(s.other_running){title='当前入口暂时无法启动';description='此服务器已有网关占用运行位置，请先进入正在运行的网关详情并停止该入口，再启动当前入口。';label='返回入口列表';action=()=>showView('gateways');}
 else if(s.deployment&&s.model_error){title='暂时无法检查模型状态';description='请检查服务器连接与容器服务，恢复后再继续。';label='检查服务器';action=()=>showView('environment');}
 else if(s.deployment&&!s.model_ready){title='先启动关联模型';description='证书已就绪，模型运行后即可启动网关。';label='前往启动模型';action=()=>showView('deployments/'+encodeURIComponent(s.deployment));}
 else if(!s.services_ready){title='准备网关服务';description='首次使用需要准备 Nginx 网关。';label='准备服务';action=()=>submit('services_start');}
 else if(!s.running){title='准备完成';description='启动后，客户端即可通过此入口调用模型。';}
 else if(s.changed){title=s.impact?.title||'有尚未生效的更改';description=s.impact?.application_message||(s.online_apply?'网关继续运行，新请求使用新配置，已有连接允许完成；无需停止再启动网关。':'先停止网关，再重新启动，新配置才会生效；期间客户端访问会中断。');if(s.online_apply){label='使新配置生效（无需重启）';action=()=>submit('gateway_apply','gateways',id);}}
 else if(!s.deployment){title='模型 API 入口已启动';description='在 API 项目中选择实例并创建团队。';label='查看 API 项目';action=()=>showView('workspaces');}
 else {title='网关已启动';description='当前配置已生效。可测试鉴权、模型调用和流式响应。';label='前往验收';action=()=>showView('reports/gateways/'+encodeURIComponent(id));}
 const next=document.createElement('div');next.className='gateway-next';const words=document.createElement('div');const h=document.createElement('h3');h.textContent=title;const p=document.createElement('p');p.textContent=description;words.append(h,p);next.append(words);if(action){const b=button(label,action);b.className='primary';next.append(b);}
 root.replaceChildren(...(detailPage==='configuration'?[gatewayConfiguration(id),next]:[stepper,cards,next]));if(s.impact&&detailPage==='configuration'){const impact=document.createElement('section');impact.className='gateway-impact';impact.setAttribute('aria-label','配置生效说明');const h=document.createElement('h4');h.textContent=s.impact.title;const cert=document.createElement('p');cert.textContent=s.impact.certificate_message;const application=document.createElement('p');application.textContent=s.impact.application_message;if(s.impact.title!==title)impact.append(h);if(s.impact.certificate_message!==description)impact.append(cert);if(s.impact.application_message!==description)impact.append(application);if(s.impact.model_message){const model=document.createElement('p');model.textContent=s.impact.model_message;impact.append(model);}if(s.impact.changes?.length){const changed=document.createElement('p');changed.textContent='与运行配置不同：'+s.impact.changes.join('、');impact.append(changed);}root.append(impact);}

}
function managementSettings(){const panel=$('management-settings');panel.hidden=!managedServices;if(!managedServices)return;const select=$('management-gateway'),previous=select.value;select.replaceChildren();for(const [id,r]of Object.entries(catalog.gateways||{})){if(r.data.config.tls_mode!=='enterprise')continue;const option=document.createElement('option');option.value=id;option.textContent=r.name+' · '+r.data.config.domain;select.append(option);}if([...select.options].some(o=>o.value===previous))select.value=previous;$('management-enable').disabled=!select.value;$('management-disable').disabled=!select.value;}
$('management-enable').onclick=safe(()=>submit('management_start','gateways',$('management-gateway').value));
$('management-disable').onclick=safe(()=>submit('management_stop','gateways',$('management-gateway').value));

function taskStep(job){
 if(job.status==='failed'&&['pull_image','services_start','download'].includes(job.action)){
  const raw=job.step||'';
  if(/registry|docker.io|镜像下载|failed to resolve|pull access|manifest|i\/o timeout/i.test(raw))return '镜像下载未完成。请检查“镜像下载来源”和服务器网络，然后重试；原始错误在诊断详情中。';
  if(job.action==='download')return '权重准备失败。请检查下载来源、磁盘空间及文件校验结果；原始错误在诊断详情中。';
  return '接入组件准备失败。请查看任务诊断，检查镜像、容器状态及端口占用后重试。';
 }
 return job.step===job.action?'正在执行'+(actionNames[job.action]||'任务'):(job.step||'等待执行');
}
function taskProgressCard(job){
 const expanded=Array.from(document.querySelectorAll('.download-progress')).find(el=>el.dataset.jobId===job.id)?.querySelector('details')?.open;const card=document.createElement('article');card.className='download-progress';card.dataset.jobId=job.id;
 const head=document.createElement('div');head.className='heading';const title=document.createElement('strong');title.textContent=actionNames[job.action]||job.action;const badge=document.createElement('span');badge.className='state '+job.status;badge.textContent=states[job.status]||job.status;head.append(title,badge);card.append(head);
 const step=document.createElement('p');step.className='hint';step.textContent=taskStep(job);if(view!=='tasks'||job.status!=='succeeded')card.append(step);
 const draft=catalog[job.composition?.kind]?.[job.composition?.id];if(draft&&job.composition?.revision&&draft.revision!==job.composition.revision){const version=document.createElement('p');version.className='hint';version.textContent=`任务使用配置 r${job.composition.revision} · 当前草稿 r${draft.revision}`;card.append(version);}
 const p=job.progress;const running=['running','pending'].includes(job.status);
 if(p){
  const phase=document.createElement('p');phase.className='hint';phase.textContent=p.kind==='weights'?(p.file_total?`文件 ${p.file_index} / ${p.file_total} · ${p.file}`:(p.phase||'正在获取模型文件清单')):running?(p.phase||'等待下载信息'):job.status==='succeeded'?'镜像准备完成':'最后下载阶段：'+(p.phase||'等待下载信息');card.append(phase);
  if(p.kind==='weights'){
   const known=Number.isFinite(p.bytes_total)&&p.bytes_total>0&&Number.isFinite(p.bytes_ready);
   const value=document.createElement('strong');value.className='download-number';value.textContent=known?`${Math.min(100,p.bytes_ready/p.bytes_total*100).toFixed(1)}%`:Number.isFinite(p.percent)?`当前文件 ${p.percent.toFixed(1)}%`:'正在获取文件进度';card.append(value);
   const amount=document.createElement('p');amount.className='download-amount';amount.textContent=known?`${downloadBytes(p.bytes_ready)} / ${downloadBytes(p.bytes_total)}`:`当前文件 ${downloadBytes(p.file_bytes||0)}`;card.append(amount);
   const info=document.createElement('p');info.className='hint';info.textContent=`已校验 ${p.files_completed||0} / ${p.file_total||0} 个文件 · ${p.phase||'等待下载'}`;card.append(info);
   if(running&&Number.isFinite(p.speed_bps)){const speed=document.createElement('p');speed.className='hint';speed.textContent='当前速度 '+downloadBytes(Date.now()/1000-(p.updated_unix||0)<5?p.speed_bps:0)+'/s';card.append(speed);}
  }
  if(p.kind==='image'){
   const layers=Object.entries(p.layers||{}),ready=layers.filter(([,state])=>['已就绪','已缓存'].includes(state)).length;
   const value=document.createElement('strong');value.className='download-number';
   const known=Number.isFinite(p.bytes_total)&&p.bytes_total>0&&Number.isFinite(p.bytes_ready);
   value.textContent=known?`${Math.min(100,p.bytes_ready/p.bytes_total*100).toFixed(1)}%`:layers.length?`${ready} / ${layers.length} 层已就绪`:'正在获取下载信息';card.append(value);
   if(known){const amount=document.createElement('p');amount.className='download-amount';amount.textContent=`${downloadBytes(p.bytes_ready)} / ${downloadBytes(p.bytes_total)} · 含本地缓存`;card.append(amount);}
   if(running&&Number.isFinite(p.speed_bps)){const speed=document.createElement('p');speed.className='hint';speed.textContent='当前速度 '+downloadBytes(Date.now()/1000-(p.updated_unix||0)<5?p.speed_bps:0)+'/s';card.append(speed);}
   if(layers.length){
    const counts=document.createElement('div');counts.className='download-counts';
    for(const [label,count] of [['已缓存',layers.filter(([,s])=>s==='已缓存').length],['下载中',layers.filter(([,s])=>s==='下载中').length],['待处理',layers.filter(([,s])=>['等待下载','等待中'].includes(s)).length],['解压 / 校验',layers.filter(([,s])=>['下载完成','解压中','校验中'].includes(s)).length],['已就绪',layers.filter(([,s])=>s==='已就绪').length]]){const item=document.createElement('span');item.textContent=`${label} ${count}`;counts.append(item);}card.append(counts);
    const details=document.createElement('details');details.open=!!expanded;const label=document.createElement('summary');label.textContent='各层进度';details.append(label);const grid=document.createElement('div');grid.className='layer-grid';
    for(const [id,state] of layers){const item=document.createElement('div');const name=document.createElement('code');name.textContent=id.slice(0,12);const status=document.createElement('span');const b=p.layer_bytes?.[id];status.textContent=state==='下载中'&&b?.total?`${(b.current/b.total*100).toFixed(1)}% · ${downloadBytes(b.current)} / ${downloadBytes(b.total)}`:state;item.append(name,status);grid.append(item);}details.append(grid);card.append(details);
   }
  }
  if(p.source){const d=document.createElement('details');const title=document.createElement('summary');title.textContent='下载诊断信息';const source=document.createElement('p');source.className='hint';source.textContent='实际来源：'+p.source;d.append(title,source);card.append(d);}
 }
 if(job.status==='succeeded'&&view!=='tasks'){const done=document.createElement('p');done.className='hint';done.textContent=job.action==='services_start'?'组件准备完成。首次使用请继续配置网关、API 密钥，再启用并验收入口。':'此任务已完成。';card.append(done);}
 if(running){const cancel=button(p?'中断下载':'取消当前任务',async()=>{const current=await api('/jobs');if(!current.some(j=>j.id===job.id&&j.status==='running')){await refresh();return;}await api('/actions/cancel?job_id='+encodeURIComponent(job.id),{method:'POST'});await refresh();});cancel.className='quiet danger';card.append(cancel);}
 if(['failed','cancelled','interrupted'].includes(job.status)&&['services_start','pull_image','download'].includes(job.action)){const retry=button('重试此操作',()=>submit(job.action,job.composition?.kind,job.composition?.id));retry.className='primary';card.append(retry);if(job.action!=='download'){const settings=document.createElement('a');settings.href='#images';settings.onclick=e=>{e.preventDefault();openImageSettings();};settings.textContent='检查镜像下载来源';settings.className='progress-link';card.append(settings);}}
 return card;
}

function downloadBytes(value){if(!Number.isFinite(value))return '—';const units=['B','KB','MB','GB','TB'];let n=Math.max(0,value),i=0;while(n>=1000&&i<units.length-1){n/=1000;i++;}return n.toFixed(i?2:0)+' '+units[i];}

function runtimeDetails(data,id){
 const box=$('asset-readiness');box.replaceChildren();
 const kpis=document.createElement('div');kpis.className='detail-kpi-strip';
 const memLabel=data.engine==='lmdeploy'?'KV 缓存比例':'显存上限比例';
 const memValue=data.engine==='llama_cpu'?'不适用':Math.round(data.gpu_memory_utilization*100)+'%';
 for(const [label,val] of [
  ['推理引擎',engineName(data.engine)],
  ['上下文长度',data.max_model_len+' tokens'],
  ['最大并发序列',String(data.max_num_seqs)],
  [memLabel,memValue],
 ]){
  const tile=document.createElement('div');tile.className='detail-kpi-tile';
  const k=document.createElement('span');k.textContent=label;
  const strong=document.createElement('strong');strong.textContent=val;
  tile.append(k,strong);kpis.append(tile);
 }
 const bento=document.createElement('div');bento.className='detail-bento';
 const mainCol=document.createElement('div');mainCol.className='detail-bento-main';
 const sideCol=document.createElement('div');sideCol.className='detail-bento-side';

 const specCard=document.createElement('section');specCard.className='parameter-section';
 const sh=document.createElement('h3');sh.textContent='基础参数';specCard.append(sh);
 const capRow=document.createElement('div');capRow.className='detail-cap-chips';
 for(const [label,enabled] of [['代码修复验收',data.verify_code],['工具调用验收',data.verify_tools],['图片理解验收',data.verify_images]]){
  const chip=document.createElement('span');chip.className='detail-cap-chip';chip.dataset.enabled=String(Boolean(enabled));
  chip.textContent=(enabled?'✓ ':'')+label+(enabled?' · 已启用':' · 关闭');
  capRow.append(chip);
 }
 specCard.append(capRow);
 const parserRows=[
  ['工具调用解析器',data.tool_parser||'未设置'],
  ['思考解析器',data.reasoning_parser||'未设置'],
 ];
 const dl=document.createElement('dl');
 for(const [k,val] of parserRows){
  const pair=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
  dt.textContent=k;dd.textContent=val;pair.append(dt,dd);dl.append(pair);
 }
 specCard.append(dl);
 mainCol.append(specCard);

 if(data.engine==='vllm'){
  const rows=vllmRows(data.vllm,presets.vllm_parameters||[]);
  mainCol.append(parameterSection('vLLM 可选参数',rows.length?rows:[['附加参数','未自定义，沿用引擎默认']]));
 }

 const linked=deploymentsUsing('runtime',id);
 sideCol.append(
  linkedDeploymentsCard('runtime',id,'推理参数方案'),
  guideStepsCard('使用步骤',[
   ['调整引擎与并发','设置上下文长度、最大并发和显存上限比例',true],
   ['绑定到部署实例',linked.length?`已绑定 ${linked.length} 个部署实例`:'在「部署实例」中新建或编辑部署并选用此方案',Boolean(linked.length),linked.length?{href:'#deployments/'+encodeURIComponent(linked[0][0]),label:'前往关联部署 →'}:{href:'#deployments',label:'前往部署实例 →'}],
   ['按监控表现调优','启动服务后在「模型服务监控」观察 KV 缓存与延迟再微调',false],
  ]),
 );
 bento.append(mainCol,sideCol);
 box.append(kpis,bento);
}

// Detail pages and operations share the existing bounded server APIs.
function renderDetailNavigation(kind,id){
 const tabs=kind==='deployments'?[['overview','总览'],['performance','性能']]:kind==='gateways'?[['overview','总览'],['configuration','入口配置与生效说明'],['certificates','证书管理']]:[['overview','总览'],['members','团队'],['docs','接口文档'],['generation','请求参数'],['trial','模型试跑']];
 const nav=$('detail-navigation');nav.hidden=false;nav.replaceChildren();
 let currentTab=null;
 for(const [key,label]of tabs){const a=document.createElement('a');a.textContent=label;a.href='#'+kind+'/'+encodeURIComponent(id)+(key==='overview'?'':'/'+key);if(detailPage===key){a.setAttribute('aria-current','page');currentTab=a;}nav.append(a);}
 currentTab?.scrollIntoView({block:'nearest',inline:'nearest'});
 if(kind==='gateways'&&detailPage==='certificates'){$('selected-actions').replaceChildren();$('inline-progress').hidden=true;}
}
function gatewayConfiguration(id){
 const {config:g,deployment}=catalog.gateways[id].data;
 return parameterSection('已保存的入口配置',[
  ['访问地址',`https://${g.domain}:${g.port}`],['监听地址',g.bind_ip],['允许来源',g.allowed_cidrs.join('、')],
  ['模型部署',name('deployments',deployment)],['证书模式',g.tls_mode==='enterprise'?'CA 签发':'本地测试'],
  ['每 IP 并发上限',g.connections_per_ip||'不限'],['推理空闲超时',`${g.read_timeout_seconds??3600} 秒`],
  ['请求体上限',g.request_body_mib===0?'不限':`${g.request_body_mib??64} MiB`],['每个工作进程连接容量',g.worker_connections??4096],
 ]);
}
function renderWorkspace(id){
 const r=catalog.workspaces[id],box=$('detail-content');box.hidden=false;box.replaceChildren();

 if(detailPage==='overview'){
  const gateway=catalog.gateways[r.data.gateway];
  const deploymentId=r.data.deployment||gateway?.data.deployment;
  workspaceOverview(box,id,{
   api,button,edit:()=>edit(id),gateway,gatewayId:r.data.gateway,
   deploymentId,deployment:catalog.deployments[deploymentId],
   usageHref:(r.data.deployment?'#usage/':'#logs/calls/')+encodeURIComponent(id),
  });
  return;
 }
 if(detailPage==='members'){workspaceMembers(box,id,api,button,confirmAction);return;}
 if(detailPage==='docs'){workspaceDocs(box,id,api,button,confirmAction);return;}
 if(detailPage==='generation'){
  let original=r;
  requestSettings(box,r,async generation=>{
   const {record}=await api('/catalog/workspaces/'+encodeURIComponent(id),{method:'PUT',body:JSON.stringify({
    name:original.name,revision:original.revision,data:{...original.data,generation},
   })});
   original=record;catalog.workspaces[id]=record;
  },'#workspaces/'+encodeURIComponent(id)+'/docs');
  return;
 }
 if(detailPage==='trial'){
  const instanceId=r.data.deployment||catalog.gateways[r.data.gateway]?.data.deployment;
  const trialPanel=document.createElement('section');trialPanel.className='project-panel trial-panel';
  const head=document.createElement('header');
  const heading=document.createElement('h3');heading.textContent='模型试跑';
  const state=document.createElement('span');state.className='trial-status-pill';
  head.append(heading,state);
  const target=document.createElement('p');target.className='trial-target';
  target.textContent='目标实例：'+name('deployments',instanceId);
  const starters=document.createElement('div');starters.className='trial-starters';starters.setAttribute('role','group');starters.setAttribute('aria-label','快捷试跑问题');
  const prompt=document.createElement('textarea'),out=document.createElement('div');
  prompt.rows=4;prompt.placeholder='输入要发送给模型的问题…（Enter 发送，Shift+Enter 换行）';prompt.setAttribute('aria-label','试跑问题');
  out.className='trial-thread';out.setAttribute('role','status');
  for(const sample of ['请用三句话介绍你自己。','用 Python 写一个快速排序函数并附简短注释。','请返回 JSON 格式的三个中国城市及其简称。']){
   const chip=document.createElement('button');chip.type='button';chip.className='trial-starter-chip';chip.textContent=sample;
   chip.onclick=()=>{prompt.value=sample;updateTrial();prompt.focus();};
   starters.append(chip);
  }
  const trial=button('发送',async()=>{
   const question=prompt.value.trim();if(!question)return;
   trial.disabled=true;prompt.readOnly=true;
   const startedAt=performance.now();
   const userTurn=document.createElement('div');userTurn.className='trial-bubble is-user';
   const userLabel=document.createElement('small');userLabel.textContent='提问';
   const userText=document.createElement('p');userText.textContent=question;
   userTurn.append(userLabel,userText);
   const pendingTurn=document.createElement('div');pendingTurn.className='trial-bubble is-assistant is-pending';
   pendingTurn.textContent='等待模型回复…';
   out.replaceChildren(userTurn,pendingTurn);
   try{
    const path='/workspaces/'+encodeURIComponent(id)+'/preview';
    const {job,request}=await api(path,{method:'POST',body:JSON.stringify({prompt:question})});
    while(out.isConnected){
     const data=await api(path+'/'+job);
     if(data.status!=='running'){
      const elapsedSec=((performance.now()-startedAt)/1000).toFixed(2);
      const replyText=data.result?.choices?.[0]?.message?.content||data.detail;
      const assistantTurn=document.createElement('div');assistantTurn.className='trial-bubble is-assistant';
      const meta=document.createElement('div');meta.className='trial-bubble-meta';
      const roleTag=document.createElement('small');roleTag.textContent='模型回复 · '+elapsedSec+' s';
      meta.append(roleTag);
      const usage=data.result?.usage;
      if(usage&&Number.isFinite(usage.total_tokens)){
       const tok=document.createElement('small');tok.textContent=`Tokens ${usage.prompt_tokens??0} + ${usage.completion_tokens??0} = ${usage.total_tokens}`;
       meta.append(tok);
      }
      const copyReply=document.createElement('button');copyReply.type='button';copyReply.className='quiet copy-btn';copyReply.textContent='复制回复';
      copyReply.onclick=async()=>{
       try{await navigator.clipboard.writeText(String(replyText||''));copyReply.dataset.copied='true';copyReply.textContent='已复制';setTimeout(()=>{if(copyReply.isConnected){delete copyReply.dataset.copied;copyReply.textContent='复制回复';}},1600);}catch{}
      };
      meta.append(copyReply);
      const answer=document.createElement('p');answer.textContent=replyText;
      const details=document.createElement('details'),summary=document.createElement('summary'),raw=document.createElement('pre');
      summary.textContent='请求与响应';raw.textContent=JSON.stringify({request,response:data.result||data.detail},null,2);details.append(summary,raw);
      assistantTurn.append(meta,answer,details);
      out.replaceChildren(userTurn,assistantTurn);
      break;
     }
     await new Promise(resolve=>setTimeout(resolve,1000));
    }
   }catch(e){out.textContent=e.message;}finally{prompt.readOnly=false;updateTrial();}
  });
  trial.className='primary';
  // IME-safe Enter-to-submit (with Safari keyCode 229 fallback); Shift+Enter inserts newline.
  prompt.addEventListener('keydown',event=>{
   if((event.metaKey||event.ctrlKey)&&event.key==='Enter'){
    event.preventDefault();
    if(!trial.disabled)trial.click();
    return;
   }
   if(event.key==='Enter'&&!event.shiftKey){
    event.preventDefault();
    if(event.isComposing||event.keyCode===229)return;
    if(!trial.disabled)trial.click();
   }
  });
  function updateTrial(){
   const known=Boolean(runtime.state && runtime.state!=='unknown');
   const ready=runtime.state==='running' && runtime.composition?.id===instanceId;
   state.textContent=ready?'使用已保存的请求参数':known?'关联实例未运行':'实例状态待确认';
   state.dataset.ready=String(ready);
   trial.disabled=prompt.readOnly || !prompt.value.trim() || (known && !ready);
  }
  prompt.oninput=updateTrial;trialPanel.addEventListener('runtime-update',updateTrial);updateTrial();
  const footer=document.createElement('div');footer.className='actions trial-footer';
  const shortcutHint=document.createElement('small');shortcutHint.className='hint';shortcutHint.textContent='Enter 发送 · Shift+Enter 换行';
  footer.append(shortcutHint,trial);
  trialPanel.append(head,target,starters,prompt,footer,out);box.append(trialPanel);
 }

}
async function openImageSettings(){
 $('image-source-result').textContent='';$('image-sources-panel').showModal();
 const inputs=[...$('image-sources-form').elements];inputs.forEach(input=>input.disabled=true);
 try{await loadImageSources(true);}catch(e){$('image-source-result').textContent=e.message;throw e;}finally{inputs.forEach(input=>input.disabled=false);}
}
function filteredJobs(){
 return filterJobs(jobs,{
  area:$('job-area').value,state:$('job-state').value,query:$('job-search').value.toLowerCase(),
 },actionNames);
}
function renderAuditSummaryStrip(){
 const box=$('audit-summary-strip');
 if(!box)return;
 const counts={all:auditRows.length,ok:0,accepted:0,denied:0,error:0};
 for(const row of auditRows){
  const [state]=auditOutcome(row.status);
  if(state in counts)counts[state]++;
 }
 const current=$('audit-result').value;
 const items=[
  ['all','全部',counts.all,''],
  ['ok','已完成',counts.ok,'ok'],
  ['accepted','已提交',counts.accepted,'running'],
  ['denied','已拒绝',counts.denied,'danger'],
  ['error','失败',counts.error,'danger'],
 ];
 box.replaceChildren(...items.map(([key,label,total,tone])=>{
  const btn=document.createElement('button');
  btn.type='button';
  btn.className='ops-kpi-pill';
  if(tone)btn.dataset.tone=tone;
  btn.setAttribute('aria-pressed',String(current===key));
  btn.append(label);
  const strong=document.createElement('strong');
  strong.textContent=String(total);
  btn.append(strong);
  btn.onclick=()=>{
   $('audit-result').value=key;
   renderAudit();
  };
  return btn;
 }));
}
function renderAudit(){
 renderAuditSummaryStrip();
 renderAuditFeed({rows:auditRows,query:$('audit-search').value,result:$('audit-result').value,actionNames,catalog,formatTime});
}
function fillObjectSelect(select,entries,preferred){const previous=preferred||select.value;const signature=JSON.stringify(entries);if(select.dataset.options!==signature){select.replaceChildren(...entries.map(([id,label])=>new Option(label,id)));select.dataset.options=signature;}if(entries.some(([id])=>id===previous))select.value=previous;}
function openReports(){
 const entries=[];
 for(const kind of ['gateways','deployments']){
  for(const [id,r] of Object.entries(catalog[kind]||{})){
   if(kind==='deployments'&&r.data.mode==='external')continue;
   entries.push([kind+'/'+id,(kind==='gateways'?'网关':'部署实例')+' · '+r.name]);
  }
 }
 const target=$('acceptance-target');
 const [,kind,id]=location.hash.split('/');
 fillObjectSelect(target,entries,id?kind+'/'+decodeURIComponent(id):target.value);
 checkAcceptance();
 renderReports();
}
async function checkAcceptance(){
 const target=$('acceptance-target').value;
 const sequence=++acceptanceSequence;
 const current=()=>view==='reports'&&sequence===acceptanceSequence&&$('acceptance-target').value===target;
 const verify=$('run-verification'),publish=$('publish-release'),status=$('acceptance-status');
 const [kind,id]=target.split('/');
 verify.disabled=publish.disabled=true;
 publish.hidden=kind!=='gateways';
 if(reportJob){status.textContent='已提交验收，结果将自动更新。';return;}
 if(!id){status.textContent='暂无可验收的网关或部署实例。';return;}
 status.textContent='正在检查运行状态…';
 try{
  let reason='';
  if(kind==='gateways'){
   const s=await api('/gateways/'+encodeURIComponent(id)+'/readiness');
   if(!s.deployment)reason='此网关由 API 项目指定模型。可选择对应的部署实例进行模型验收。';
   else if(s.busy)reason='已有任务正在执行。';
   else if(!s.running)reason='请先在网关详情启动此网关。';
   else if(!s.certificate_ready)reason='请先配置有效证书。';
   else if(s.changed)reason='请先在网关详情应用配置变更。';
   else if(!s.model_ready)reason='关联部署实例尚未就绪。';
  }else{
   const s=await api('/status');
   if(s.state!=='running'||s.composition?.id!==id)reason='请先启动此部署实例。';
  }
  if(!current())return;
  verify.disabled=Boolean(reason);publish.disabled=Boolean(reason)||kind!=='gateways';
  status.textContent=reason;
 }catch(error){if(current())status.textContent='无法检查验收条件：'+error.message;}
}
$('acceptance-target').onchange=()=>{
 const [kind,id]=$('acceptance-target').value.split('/');
 if(id)history.replaceState(null,'','#reports/'+kind+'/'+encodeURIComponent(id));
 checkAcceptance();
};
async function runAcceptance(action){
 const [kind,id]=$('acceptance-target').value.split('/');
 $('run-verification').disabled=$('publish-release').disabled=true;
 try{await submit(action,kind,id);}finally{if(view==='reports')await checkAcceptance();}
}
$('run-verification').onclick=safe(()=>runAcceptance('verify'));
$('publish-release').onclick=safe(()=>runAcceptance('publish'));
$('image-settings').onclick=safe(openImageSettings);$('image-sources-close').onclick=()=>$('image-sources-panel').close();
$('audit-refresh').onclick=safe(auditView);$('audit-search').oninput=renderAudit;$('audit-result').onchange=renderAudit;
for(const id of ['job-area','job-state','job-search'])$(id).oninput=()=>{jobsSignature='';history.replaceState(null,'','#tasks');if(!filteredJobs().some(j=>j.id===activeJob)){activeJob='';$('events').hidden=true;$('task-snapshot').hidden=true;}renderJobs();const job=jobs.find(j=>j.id===activeJob);if(job)showJob(job).catch(e=>notice(e.message,true));};
function resourceDetails(kind,data,id){
 const box=$('detail-content');box.hidden=false;
 const bento=document.createElement('div');bento.className='detail-bento';
 const mainCol=document.createElement('div');mainCol.className='detail-bento-main';
 const sideCol=document.createElement('div');sideCol.className='detail-bento-side';

 const specCard=document.createElement('section');specCard.className='parameter-section';
 const sh=document.createElement('h3');sh.textContent=kind==='models'?'模型权重配置':'推理引擎镜像配置';
 specCard.append(sh);
 const dl=document.createElement('dl');
 const addRow=(label,value,copyVal='')=>{
  const pair=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');
  dt.textContent=label;
  if(copyVal){
   dd.className='detail-copy-dd';
   const code=document.createElement('code');code.textContent=value;
   dd.append(code,copyInlineButton(copyVal,'复制'));
  }else{
   dd.textContent=value;
  }
  pair.append(dt,dd);dl.append(pair);
 };
 if(kind==='models'){
  const isLocal=!data.source;
  const isGguf=/\.gguf$/i.test(data.model_path||'');
  addRow('默认服务模型名',data.model_name||'未设置',data.model_name||'');
  addRow('来源方式',isLocal?(isGguf?'服务器本地 GGUF 文件':'服务器本地权重目录'):'远程仓库下载');
  if(data.model_path)addRow('服务器权重路径',data.model_path,data.model_path);
  if(data.source?.repo)addRow('模型仓库',data.source.repo,data.source.repo);
  if(data.source?.revision)addRow('仓库版本',data.source.revision);
  if(data.source?.endpoint)addRow('下载站点',data.source.endpoint);
  if(data.source?.file)addRow('指定文件',data.source.file);
 }else{
  addRow('推理引擎',engineName(data.engine));
  addRow('镜像版本',imageVersionLabel(data.reference));
  addRow('Docker 镜像地址',data.reference,data.reference);
  addRow('下载来源',data.reference.startsWith('sha256:')?'服务器本地已有镜像':'使用全局镜像下载来源设置');
 }
 specCard.append(dl);
 mainCol.append(specCard);

 const field=kind==='models'?'model':'image';
 const linked=deploymentsUsing(field,id);
 sideCol.append(
  linkedDeploymentsCard(field,id,kind==='models'?'模型权重':'推理镜像'),
  guideStepsCard('如何使用此'+(kind==='models'?'模型权重':'推理镜像'),kind==='models'?[
   ['确认权重已就绪','查看上方状态卡；远程权重需先下载，本地文件可直接校验使用',!data.source],
   ['关联到部署实例',linked.length?`已有 ${linked.length} 个部署实例引用此权重`:'在「部署实例」中新建配置并选中此权重与推理参数',Boolean(linked.length),linked.length?{href:'#deployments/'+encodeURIComponent(linked[0][0]),label:'打开关联部署 →'}:{href:'#deployments',label:'去新建部署实例 →'}],
   ['启动并对外开放','启动部署实例后，在「模型 API 接入」即可在线试跑与发放密钥',false],
  ]:[
   ['拉取或校验镜像','查看上方状态卡；如未就绪可点击「下载推理引擎镜像」',data.reference.startsWith('sha256:')],
   ['在部署实例中选中',linked.length?`已有 ${linked.length} 个部署实例使用此镜像`:'在「部署实例」中选择「容器镜像」模式并绑定此镜像',Boolean(linked.length),linked.length?{href:'#deployments/'+encodeURIComponent(linked[0][0]),label:'打开关联部署 →'}:{href:'#deployments',label:'去新建部署实例 →'}],
   ['启动容器推理服务','分配 GPU 并启动实例，通过「运行日志」跟踪加载进度',false],
  ]),
 );

 bento.append(mainCol,sideCol);
 box.replaceChildren(bento);
}

function renderOverview(){
 $('overview-state').textContent=runtime.state?instanceState(runtime.state):'读取中';
 $('overview-state').dataset.state=runtime.state||'unknown';
 $('overview-instance').textContent=runtime.composition?.name||'';
 const link=$('overview-detail'),perf=$('overview-perf');
 const hasOwner=Boolean(runtime.composition?.id);
 link.hidden=!hasOwner;
 if(hasOwner)link.href='#deployments/'+encodeURIComponent(runtime.composition.id);
 else link.removeAttribute('href');
 if(perf){
  perf.hidden=!hasOwner||runtime.state!=='running';
  if(!perf.hidden)perf.href='#deployments/'+encodeURIComponent(runtime.composition.id)+'/performance';
 }
}

let editorRequest;
async function runEditor(action,...args){
 if(!connected)throw Error('请先登录控制台');
 const route=location.hash;
 editorRequest??=import('./ui/features/record-editor.js').then(({createRecordEditor})=>createRecordEditor({
  api,button,confirmAction,notice,parameterSection,bytes,titles:recordTitles,fields,safe,
  getResources:()=>({catalog,presets,runtime}),
  getRoute:()=>({kind:view,page:detailPage}),
  isConnected:()=>connected,
  onSaved:async target=>{
   const {kind,id,page,local}=target;
   selection[kind]=id;
   const subpage=kind==='workspaces'&&['access','generation'].includes(page)?'/'+page:'';
   showView(kind+'/'+encodeURIComponent(id)+subpage);
   await load();
   if(kind==='gateways'){
    const state=await api('/gateways/'+id+'/readiness');
    notice('已保存。'+(state.impact?.title||'请查看入口状态')+'。');
    await gatewayWorkflow(id);
   }else notice(local?'检测通过，配置已保存。':'配置已保存。运行实例继续使用原有快照。');
  },
  onDeleted:async kind=>{
   delete selection[kind];
   await load();
   showView(kind);
  },
 })).catch(error=>{editorRequest=null;throw error;});
 const [editor]=await Promise.all([editorRequest,ensurePresets()]);
 if(location.hash===route)return editor[action](...args);
}
const edit=(id,mode)=>runEditor('open',id,mode);
$('deployment-back').onclick=()=>showView(view);
$('create').onclick=safe(()=>edit());

const certificates=createCertificateEditor({
 api,showView,confirmAction,load,notice,
 getGateway:id=>catalog.gateways?.[id],
 isActive:id=>view==='gateways'&&detailId===id&&detailPage==='certificates',
});
const logs=createLogs({
 api,showView,fillObjectSelect,formatTime,
 openJob:job=>showView('tasks/'+encodeURIComponent(job.id)),
 isActive:()=>view==='logs',getCatalog:kind=>catalog[kind]||{},
});

if($('engine-refresh'))$('engine-refresh').onclick=safe(()=>refreshEngineHistory(true));
if($('task-copy-log')){
 $('task-copy-log').onclick=async()=>{
  const text=Array.from($('events').children,li=>li.textContent).join('\n');
  if(!text)return;
  const btn=$('task-copy-log');
  try{
   await navigator.clipboard.writeText(text);
   btn.dataset.copied='true';btn.textContent='已复制';
   setTimeout(()=>{if(btn.isConnected){delete btn.dataset.copied;btn.textContent='复制日志';}},1800);
  }catch{notice('复制失败，请手动选择日志文本',true);}
 };
}

// Fallback for browsers without native <dialog closedby="any"> light-dismiss support.
if(!('closedBy' in HTMLDialogElement.prototype)){
 const outside=(e,dialog)=>{
  const r=dialog.getBoundingClientRect();
  return e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom;
 };
 for(const dialog of document.querySelectorAll('dialog[closedby="any"]')){
  let pressedOutside=false;
  dialog.addEventListener('pointerdown',e=>{pressedOutside=outside(e,dialog);});
  dialog.addEventListener('pointerup',e=>{if(pressedOutside&&outside(e,dialog))dialog.close();});
 }
}

// Press '/' outside text fields or dialogs to focus the active view's search input.
document.addEventListener('keydown',e=>{
 if(e.key!=='/'||e.ctrlKey||e.metaKey||e.altKey)return;
 const tag=document.activeElement?.tagName;
 if(['INPUT','TEXTAREA','SELECT'].includes(tag)||document.activeElement?.isContentEditable)return;
 if(document.querySelector('dialog[open]'))return;
 const candidate=
  view==='tasks'?$('job-search'):
  view==='audit'?$('audit-search'):
  view==='logs'?$('log-search'):
  view==='models'&&!detailId&&modelMode==='discover'?$('model-search'):
  fields[view]&&!detailId?$('catalog-search'):null;
 if(candidate&&!candidate.hidden&&candidate.offsetParent!==null){
  e.preventDefault();
  candidate.focus();
  candidate.select?.();
 }
});

showView(location.hash.slice(1));
initAuth().catch(error=>{
 document.body.classList.remove('auth-pending');
 notice(error.message,true);
});
startPolling(()=>refresh({background:true}),error=>notice(error.message,true));
