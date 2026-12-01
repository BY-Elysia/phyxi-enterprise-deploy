import { addVllmEditor, readVllm } from './runtime-options.js';
import { addGenerationEditor, readGeneration } from './generation.js';
import { mountModelPathPicker } from '../../model-path-picker.js';
import { actionIcon } from '../icons.js';


export function createRecordEditor({
 api,button,confirmAction,notice,parameterSection,bytes,titles,fields,
 getResources,getRoute,isConnected,onSaved,onDeleted,safe,
}) {
 const $ = id => document.getElementById(id);
 let editing;

 function editorField([key,title,type,fallback],data){
  const label=document.createElement('label');label.textContent=title;
  let input;
  if(type.startsWith('ref:')||['engine','gpu-engine','endpoint','tls','inference-mode','binary'].includes(type)){
   input=document.createElement('select');
   const {catalog,presets}=getResources();
   const options=type.startsWith('ref:')?[['','无'],...Object.entries(catalog[type.slice(4)]||{}).map(([id,r])=>[id,r.name])]:
    type==='inference-mode'?[['container','容器镜像'],['native','本机 vLLM 环境'],['external','连接本机已有服务']]:
    type==='binary'?[]:
    type==='endpoint'?presets.endpoints.map(p=>[p.url,p.name]):
    type==='gpu-engine'?[['vllm','vLLM'],['sglang','SGLang'],['lmdeploy','LMDeploy']]:
    type==='engine'?[['vllm','vLLM · NVIDIA'],['sglang','SGLang · NVIDIA'],['lmdeploy','LMDeploy · NVIDIA'],['llama_cpu','llama.cpp · CPU 测试']]:
    [['enterprise','CA 签发证书（推荐）'],['self_signed','自签 · 仅本地测试']];
   for(const [value,text] of options)input.append(new Option(text,value));
  }else{
   input=document.createElement('input');
   input.type=type==='checkbox'?'checkbox':['number','decimal'].includes(type)?'number':'text';
   if(type==='decimal')input.step='0.01';
   if(type==='number')input.min=['connections_per_ip','request_body_mib'].includes(key)?'0':'1';
   input.required=!['optional','checkbox'].includes(type);
  }
  input.name=key;
  if(key==='domain')input.placeholder='例如 api.example.com；本地测试可填 localhost';
  const value=data[key]??fallback;
  if(type==='checkbox')input.checked=value;
  else input.value=Array.isArray(value)?value.join(', '):value;
  label.append(input);
  return label;
 }

 function editorButton(text,action){
  const control=button(text,action);
  control.type='button';
  return control;
 }

 function mountAssetModes(local){
  const nav=$('asset-source-mode');
  nav.className='asset-source-tabs page-tabs';
  const models=editing.kind==='models';
  nav.setAttribute('aria-label',models?'模型权重来源':'推理镜像来源');
  const modes=models?[['download','下载新权重'],['local','添加已有权重']]:[['download','从仓库下载'],['local','检测本机镜像']];
  for(const [mode,label] of modes){
   const control=editorButton(label,()=>{if(!$('record-form').dataset.saving)edit(undefined,mode);});
   control.setAttribute('aria-pressed',String((mode==='local')===local));
   nav.append(control);
  }
 }

 function mountLocalModel(data){
  const box=$('local-asset-fields');
  editing.modelPath=mountModelPathPicker(box,api,data.model_path||'',selected=>{
   if($('record-form').dataset.saving)return;
   $('editor-error').textContent='';
   $('record-form').querySelector('button[type=submit]').disabled=!selected;
  });
  box.append(editorField(['model_name','默认服务模型名（可选）','optional',''],data));
 }

 function mountLocalImages(data){
  const target=editing,box=$('local-asset-fields'),submit=$('record-form').querySelector('button[type=submit]');
  const label=editorField(['engine','检测推理引擎','gpu-engine','vllm'],data);
  const engine=label.querySelector('select');
  const imageLabel=document.createElement('label');imageLabel.textContent='检测到的服务器镜像';
  const image=document.createElement('select');image.name='local_image';image.required=true;imageLabel.append(image);
  const details=document.createElement('div');details.className='asset-detection-result';details.setAttribute('role','status');
  let candidates=[],request=0;
  function present(){
   const selected=candidates.find(item=>item.id===image.value);
   submit.disabled=!selected;
   if(!selected){details.textContent='';return;}
   details.replaceChildren(parameterSection('镜像信息',[
    ['仓库与标签',selected.reference],['平台','Linux '+selected.architecture],
    ['镜像大小',selected.size_bytes?bytes(selected.size_bytes):'暂无数据'],['本地镜像 ID',selected.id],
   ]));
  }
  async function discover(){
   const current=++request,preferred=image.value||data.reference;
   candidates=[];image.replaceChildren(new Option('检测中…',''));image.disabled=true;submit.disabled=true;
   details.textContent='正在检测部署服务器的 Docker 镜像…';
   try{
    const result=await api('/images/local?'+new URLSearchParams({engine:engine.value}));
    if(editing!==target||!box.contains(image)||current!==request)return;
    candidates=result.images;
    const options=candidates.map(row=>new Option(row.reference,row.id));
    if(candidates.length>1)options.unshift(new Option('请选择镜像',''));
    image.replaceChildren(...options);
    if(!candidates.length){
     image.append(new Option('未检测到可添加的镜像',''));
     details.textContent='服务器的 Docker 中没有检测到匹配的镜像。可切到「从仓库下载」添加来源。';
     return;
    }
    if(candidates.some(row=>row.id===preferred))image.value=preferred;
    image.disabled=false;present();
   }catch(error){
    if(editing!==target||!box.contains(image)||current!==request)return;
    image.replaceChildren(new Option('镜像检测失败',''));
    details.textContent=error.message;
   }
  }
  engine.onchange=discover;image.onchange=present;
  box.append(label,editorButton('重新检测',discover),imageLabel,details);
  discover();
 }

 function edit(id,mode){
  if(!isConnected())throw Error('请先登录控制台');
  const {kind,page:detailPage}=getRoute(),{catalog,presets}=getResources();
  const r=catalog[kind]?.[id],form=$('record-form'),recordName=form.elements.record_name;
  const asset=kind==='models'||kind==='images';
  const existingLocal=r&&(kind==='models'?!r.data.source:kind==='images'&&r.data.reference.startsWith('sha256:'));
  const local=asset&&(mode?mode==='local':Boolean(existingLocal));
  editing={kind,id:id||crypto.randomUUID(),revision:r?.revision||0,page:r?detailPage:'overview',local};
  delete form.dataset.saving;
  $('editor-fields').before(recordName.parentElement);
  form.reset();recordName.parentElement.hidden=false;recordName.required=!local;
  recordName.value=r?.name||'';recordName.placeholder=local?'留空时自动命名':'';
  $('record-name-label').textContent=local?'配置名称（可选）':kind==='workspaces'?'项目名称':'配置名称';
  const save=form.querySelector('button[type=submit]');
  save.disabled=false;
  save.textContent=local?(kind==='models'?(r?'检测并保存':'检测并添加'):'确认使用此镜像'):'保存配置';
  const objectName=(kind==='workspaces'?' ':'')+titles[kind];
  const newTitle=local?(kind==='models'?'添加已有权重':'添加本机镜像'):'新建'+objectName;
  $('editor-title').textContent=r?'编辑'+objectName:local&&kind==='models'?'模型权重':newTitle;
  $('editor-error').textContent='';
  $('editor-fields').replaceChildren();$('local-asset-fields').replaceChildren();$('asset-source-mode').replaceChildren();
  $('delete-record').hidden=!r||kind==='workspaces';
  if(asset&&!r)mountAssetModes(local);
  let data={...r?.data};
  if(local){
   if(kind==='models')mountLocalModel(data);else mountLocalImages(data);
   const options=optionalSettings($('local-asset-fields'));
   if(kind==='models')options.append(form.elements.model_name.parentElement);
   options.append(recordName.parentElement);
  }else{
   if(kind==='models')Object.assign(data,{
    source_repo:data.source?.repo||'',source_endpoint:data.source?.endpoint||'',
    source_revision:data.source?.revision||'main',source_file:data.source?.file||'',
   });
   if(kind==='gateways')data={deployment:data.deployment,...data.config};
   for(const field of fields[kind])$('editor-fields').append(editorField(field,data));
   if(kind==='workspaces'){
    const {catalog,runtime}=getResources();
    for(const [key,label] of [['gateway','接入网关'],['deployment','部署实例']]){
     const field=form.elements[key];field.required=true;
     field.options[0].textContent='请选择'+label;field.options[0].disabled=true;
    }
    const select=form.elements.deployment;
    for(const opt of select.options){
     const item=catalog.deployments?.[opt.value];if(!item)continue;
     const model=item.data.model_name||catalog.models?.[item.data.model]?.data.model_name;
     const status=item.data.mode==='external'?'外部服务':runtime.composition?.id===opt.value?({running:'运行中',starting:'启动中',exited:'已退出',unconfirmed:'待核实'}[runtime.state]||'状态未知'):runtime.state==='absent'||runtime.composition?.id?'未运行':'状态未知';
     opt.textContent=[item.name,model,status].filter(Boolean).join(' · ');
    }
   }
   if(kind==='models')form.elements.source_repo.required=true;
   addPresetPicker(kind,Boolean(r));groupEditor(kind);
   if(kind==='runtimes'){
    form.elements.engine.onchange=()=>{
     if(form.elements.engine.value==='llama_cpu'){form.elements.max_model_len.value=512;form.elements.max_num_seqs.value=1;}
    };
    addVllmEditor(data,{
     target:$('editor-fields'),form,schema:presets.vllm_parameters||[],button,
    });
   }
   if(kind==='workspaces'){
    const target=optionalSettings($('editor-fields'),'生成预设');
    addGenerationEditor(data,{target,button});
   }
  }
  if(!$('editor').open)$('editor').showModal();
  if(kind==='deployments'){
   loadGpuChoices().catch(e=>notice(e.message,true));
   mountInferenceMode(form,data);
  }
 }

 $('close-editor').onclick=$('discard-editor').onclick=()=>$('editor').close();
 $('record-form').onsubmit=async event=>{
  event.preventDefault();
  const target=editing,form=event.target,submit=form.querySelector('button[type=submit]');
  if(submit.disabled)return;
  const oldText=submit.textContent;
  submit.disabled=true;form.dataset.saving='true';$('editor-error').textContent='';
  submit.textContent=target.local?'正在检测…':target.kind==='models'?'保存并解析版本…':'保存中…';
  try{
   const fieldsOfForm=form.elements,kind=target.kind;
   const query=new URLSearchParams();
   let data={};
   if(target.local){
    query.set('local','true');
    if(kind==='models'){
     data={model_path:target.modelPath.read(),model_name:fieldsOfForm.model_name.value.trim(),source:null};
    }else{
     if(!fieldsOfForm.local_image.value)throw Error('请先选择检测到的镜像');
     data={engine:fieldsOfForm.engine.value,reference:fieldsOfForm.local_image.value};
    }
   }else{
    for(const [key,,type] of fields[kind]){
     const input=fieldsOfForm[key];
     data[key]=type==='checkbox'?input.checked:['number','decimal'].includes(type)?Number(input.value):input.value.trim();
    }
    if(kind==='runtimes')data.vllm=readVllm(form);
    if(kind==='workspaces')data.generation=readGeneration(form);
    if(kind==='models'){
     const {model_name,source_repo,source_revision,source_file,source_endpoint}=data;
     data={model_name,model_path:'',source:{repo:source_repo,revision:source_revision||'main',file:source_file,endpoint:source_endpoint}};
    }
    if(kind==='deployments'){
     data.gpu_uuids=data.gpu_uuids.split(',').map(value=>value.trim()).filter(Boolean);
     if(data.mode!=='native')data.native_binary='';
     if(data.mode!=='container')data.image='';
     if(data.mode==='external'){data.model='';data.runtime='';data.gpu_uuids=[];}
    }
    if(kind==='gateways'){
     data.allowed_cidrs=data.allowed_cidrs.split(',').map(value=>value.trim()).filter(Boolean);
     const deployment=data.deployment;delete data.deployment;
     const old=getResources().catalog.gateways?.[target.id]?.data.config||{};
     for(const key of ['cert_file','key_file','ca_file'])data[key]=old[key]||'';
     data={deployment,config:data};
    }
   }
   const path='/catalog/'+kind+'/'+target.id+(query.size?'?'+query:'');
   await api(path,{method:'PUT',body:JSON.stringify({name:fieldsOfForm.record_name.value.trim(),revision:target.revision,data})});
   if(editing===target)$('editor').close();
   await onSaved(target);
  }catch(error){if(editing===target)$('editor-error').textContent=error.message;}
  finally{if(editing===target){delete form.dataset.saving;submit.disabled=false;submit.textContent=oldText;}}
 };

 $('delete-record').onclick=async()=>{
  const target=editing,catalog=getResources().catalog;
  const confirmed=await confirmAction({
   title:'删除配置',description:'删除后无法在配置列表中恢复。被其他配置引用或正在使用的配置会拒绝删除，不删除服务器上的权重文件或镜像。',
   accept:'删除配置',danger:true,facts:[['配置',catalog[target.kind]?.[target.id]?.name||'所选配置']],
  });
  if(!confirmed||editing!==target)return;
  try{
   await api(`/catalog/${target.kind}/${target.id}`,{method:'DELETE'});
   if(editing===target)$('editor').close();
   await onDeleted(target.kind);
  }catch(error){if(editing===target)$('editor-error').textContent=error.message;}
 };

 function customModel(){
  edit();
  const picker=$('model-preset-select');
  picker.value='custom';
  picker.dispatchEvent(new Event('change'));
  $('record-form').elements.record_name.value='';
  $('record-form').elements.model_name.value='';
 }
 function chooseModelPreset(preset){
  edit();const picker=$('model-preset-select');picker.value=preset.id;picker.dispatchEvent(new Event('change'));
  $('editor-title').textContent='添加 '+preset.name;
  const info=document.createElement('p');info.id='model-selection-note';info.className='model-selection-note';info.textContent=modelPresetSummary(preset);
  $('editor-fields').prepend(info);
 }

 function modelPresetSummary(preset){return `${preset.parameters_b}B${preset.active_parameters_b?' · 激活 '+preset.active_parameters_b+'B':''} · ${preset.precision} · 权重约 ${bytes(preset.weight_bytes)}`;}

 function customImage(){
  edit();
  const fields=$('record-form').elements,picker=$('image-preset-select');
  picker.value='custom';
  picker.dispatchEvent(new Event('change'));
  fields.reference.value='';
  fields.record_name.value='';
 }
 function chooseImagePreset(preset,version){
  edit();
  const picker=$('image-preset-select');
  picker.value=preset.id;
  picker.dispatchEvent(new Event('change'));
  const versions=$('image-version-select');
  versions.value=version.version;
  versions.dispatchEvent(new Event('change'));
 }

 function addImagePresetPicker(isExisting){
  const {presets}=getResources();
  const f=$('record-form').elements,box=document.createElement('div');box.className='wide preset-picker image-version-picker';
  const label=document.createElement('label');label.textContent='推理后端';const picker=document.createElement('select');picker.id='image-preset-select';picker.append(new Option('自定义镜像地址','custom'));for(const p of presets.images)picker.append(new Option(p.name,p.id));label.append(picker);
  const versionLabel=document.createElement('label');versionLabel.textContent='镜像版本';const versions=document.createElement('select');versions.id='image-version-select';versionLabel.append(versions);
  const info=document.createElement('p');info.className='hint';
  const apply=()=>{const p=presets.images.find(p=>p.id===picker.value),v=p?.versions.find(v=>v.version===versions.value);if(!v)return;f.reference.value=v.reference;f.engine.value=p.engine;if(!isExisting)f.record_name.value=p.name+' '+v.version;info.textContent='官方版本 '+v.version+' · Linux '+v.platforms.join(' / ')+'。'+p.note;};
  picker.onchange=()=>{const p=presets.images.find(p=>p.id===picker.value);versions.replaceChildren();versionLabel.hidden=!p;f.reference.readOnly=Boolean(p);f.reference.parentElement.hidden=false;f.engine.disabled=Boolean(p);if(!p){info.textContent='';return;}for(const v of p.versions)versions.append(new Option(v.version,v.version));versions.value=p.default_version;apply();};
  versions.onchange=apply;box.append(label,versionLabel,info);$('editor-fields').prepend(box);
  const match=presets.images.find(p=>p.versions.some(v=>v.reference===f.reference.value||v.tag_reference===f.reference.value));
  if(match){const original=f.reference.value;picker.value=match.id;picker.onchange();versions.value=match.versions.find(v=>v.reference===original||v.tag_reference===original).version;apply();if(isExisting)f.reference.value=original;}
  else if(!isExisting){picker.value=presets.images[0].id;picker.onchange();}else{picker.value='custom';picker.onchange();}
 }



 function mountInferenceMode(form,data){
  const f=form.elements,mode=f.mode,binary=f.native_binary;
  mode.parentElement.classList.add('sr-only');
  const modeWrap=document.createElement('div');modeWrap.className='wide mode-selector-block';
  const modeLabel=document.createElement('span');modeLabel.className='mode-selector-label';modeLabel.textContent='接入方式';
  const modeCards=document.createElement('div');modeCards.className='mode-card-grid';modeCards.setAttribute('role','group');modeCards.setAttribute('aria-label','选择接入方式');
  const modeSpecs=[
   ['container','容器镜像','通过 Docker 运行 vLLM / SGLang / LMDeploy','container','#1c1917','#f2f1ed'],
   ['native','本机 vLLM','直接托管本机已安装的 vLLM 进程','terminal','#c2410c','#fff7ed'],
   ['external','已有服务','登记已运行的 OpenAI 兼容服务地址','plug','#3f3f46','#f4f4f5'],
  ];
  const modeButtons=modeSpecs.map(([value,title,desc,iconName,color,bg])=>{
   const card=document.createElement('button');card.type='button';card.className='mode-card';card.dataset.modeValue=value;
   const head=document.createElement('span');head.className='mode-card-head';
   const badge=document.createElement('span');badge.className='mode-card-icon';badge.style.color=color;badge.style.background=bg;
   const ic=actionIcon(iconName);if(ic)badge.append(ic);
   const strong=document.createElement('strong');strong.textContent=title;
   head.append(badge,strong);
   const small=document.createElement('small');small.textContent=desc;
   card.append(head,small);
   card.onclick=()=>{mode.value=value;mode.dispatchEvent(new Event('change'));};
   modeCards.append(card);
   return card;
  });
  modeWrap.append(modeLabel,modeCards);
  const feedback=document.createElement('p');feedback.className='hint wide';
  const detect=editorButton('检测服务返回的模型',async()=>{
   const port=f.port.value;
   try{
    const result=await api('/native-inference/'+encodeURIComponent(port)+'/models');
    if(!mode.isConnected||f.port.value!==port||mode.value!=='external')return;
    names.replaceChildren(...result.models.map(id=>new Option(id,id)));
    if(!result.models.includes(f.model_name.value))f.model_name.value=result.models[0];
    feedback.textContent='已检测到 '+result.models.length+' 个模型，请确认服务模型名。';
   }catch(error){feedback.textContent=error.message;}
  });
  const names=document.createElement('datalist');names.id='native-service-models';
  mode.parentElement.after(modeWrap,feedback,detect,names);
  async function render(){
   for(const btn of modeButtons)btn.setAttribute('aria-pressed',String(btn.dataset.modeValue===mode.value));
   const native=mode.value==='native',external=mode.value==='external';
   for(const field of ['model','runtime','gpu_uuids'])f[field].parentElement.hidden=external;
   const gpuBox=form.querySelector('.gpu-list');if(gpuBox)gpuBox.hidden=external||(native&&!f.gpu_uuids.value&&gpuBox.dataset.unavailable==='true');
   f.gpu_uuids.placeholder=native?'留空由 vLLM 选择设备':'CPU 后端留空';
   f.image.parentElement.hidden=native||external;binary.parentElement.hidden=!native;
   detect.hidden=!external;
   f.model_name.required=external;
   f.model_name.setAttribute('list',external?names.id:'');
   feedback.textContent=external?'填写宿主机的 API 端口并检测模型。平台只读取服务，不接管进程。':'';
   if(native){
    try{
     const {binaries}=await api('/native-inference');
     if(!mode.isConnected||mode.value!=='native')return;
     binary.replaceChildren(...binaries.map(path=>new Option(path,path)));
     if(binaries.includes(data.native_binary))binary.value=data.native_binary;
     feedback.textContent=binaries.length?'':'执行器未发现 vLLM，可在安装时用 --vllm-bin 指定环境中的 bin/vllm。';
    }catch(error){feedback.textContent=error.message;}
   }
  }
  mode.onchange=render;render();
 }

 async function loadGpuChoices(){
  const input=$('record-form').elements.gpu_uuids;
  const box=document.createElement('div');box.className='wide gpu-list';input.parentElement.after(box);
  try{
   const devices=await api('/gpus');if(!devices.length)return;
   for(const gpu of devices){
    const label=document.createElement('label');label.className='gpu gpu-rich';
    const check=document.createElement('input');check.type='checkbox';
    const selected=input.value.split(',').map(v=>v.trim()).includes(gpu.uuid);
    check.checked=selected;
    label.classList.toggle('is-selected',selected);
    const pct=gpu.total_mib>0?Math.min(100,Math.round(gpu.used_mib/gpu.total_mib*100)):0;
    const freeGib=gpu.total_mib>0?Math.max(0,(gpu.total_mib-gpu.used_mib)/1024).toFixed(1):'—';
    const body=document.createElement('span');body.className='gpu-body';
    const top=document.createElement('div');top.className='gpu-top';
    const title=document.createElement('strong');title.textContent=gpu.name;
    const mem=document.createElement('span');mem.className='gpu-mem';
    mem.textContent=`${(gpu.used_mib/1024).toFixed(1)} / ${(gpu.total_mib/1024).toFixed(1)} GiB · 可用 ${freeGib} GiB`;
    top.append(title,mem);
    const bar=document.createElement('progress');bar.max=100;bar.value=pct;bar.className='gpu-vram-bar';
    if(pct>=85)bar.dataset.level='danger';else if(pct>=50)bar.dataset.level='warn';
    bar.setAttribute('aria-label',gpu.name+' 显存占用');
    const detail=document.createElement('small');detail.textContent=gpu.uuid;
    body.append(top,bar,detail);
    check.onchange=()=>{
     const ids=new Set(input.value.split(',').map(v=>v.trim()).filter(Boolean));
     if(check.checked)ids.add(gpu.uuid);else ids.delete(gpu.uuid);
     input.value=[...ids].join(', ');
     label.classList.toggle('is-selected',check.checked);
    };
    label.append(check,body);box.append(label);
   }
  }
  catch(e){box.dataset.unavailable='true';box.hidden=$('record-form').elements.mode.value==='external'||($('record-form').elements.mode.value==='native'&&!input.value);box.textContent='当前主机未检测到 NVIDIA GPU，CPU 或本机 Metal 部署留空即可';box.title=e.message;}
 }

 function addPresetPicker(kind,isExisting){
  if(kind==='images')return addImagePresetPicker(isExisting);
  if(kind!=='models')return;
  const {presets}=getResources();
  const label=document.createElement('label');label.className='wide preset-picker';label.textContent='选择模型来源';
  const select=document.createElement('select');select.id='model-preset-select';
  select.append(new Option('自定义模型来源','custom'),...presets.models.map(p=>new Option(p.name,p.id)));
  const hint=document.createElement('p');hint.className='hint';
  const f=$('record-form').elements;
  select.onchange=()=>{
   const preset=presets.models.find(p=>p.id===select.value);
   const info=$('model-selection-note');
   if(info){info.hidden=!preset;if(preset)info.textContent=modelPresetSummary(preset);}
   if(!isExisting)$('editor-title').textContent=preset?'添加 '+preset.name:'新建模型权重';
   f.source_repo.value=preset?.repo||'';f.source_revision.value=preset?.revision||'main';f.source_file.value='';
   if(preset){
    f.record_name.value=preset.name;f.model_name.value=preset.model_name;
   }
   hint.textContent=preset?.note||'';
  };
  label.append(select,hint);$('editor-fields').prepend(label);
  if(!isExisting&&presets.models.length){select.value=presets.models[0].id;select.onchange();}
 }


 function optionalSettings(target,title='可选设置'){
  const details=document.createElement('details');
  details.className='editor-options wide';
  const summary=document.createElement('summary');
  summary.textContent=title;
  details.append(summary);
  target.append(details);
  return details;
 }

 function groupEditor(kind){
  const advanced={
   models:['source_revision','source_file'],
   runtimes:['tool_parser','reasoning_parser','verify_code','verify_tools','verify_images'],
   gateways:['port','allowed_cidrs','connections_per_ip','read_timeout_seconds','request_body_mib','worker_connections'],
   workspaces:['credential_env'],
  }[kind];
  if(!advanced)return;
  const details=optionalSettings($('editor-fields'));
  for(const key of advanced)details.append($('record-form').elements[key].parentElement);
 }
 return {open:edit,customModel,chooseModelPreset,customImage,chooseImagePreset};
}
