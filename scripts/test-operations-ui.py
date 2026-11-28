#!/usr/bin/env python3
"""Browser navigation/log-source regression using bounded API fixtures; no production actions."""
import json
import os
import pathlib
import re
import socket
import sqlite3
import subprocess
import tempfile
import time
import urllib.request
from playwright.sync_api import sync_playwright, expect
ROOT=pathlib.Path(__file__).resolve().parents[1]
TOKEN='11111111-1111-4111-8111-111111111111'

def main():
 with tempfile.TemporaryDirectory(prefix='phyxi-operations-ui-') as tmp:
  pathlib.Path(tmp,'token').write_text(TOKEN)
  with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
  proc=subprocess.Popen([str(ROOT/'target/release/phyxi-console')],env={**os.environ,'PHYXI_STATE_DIR':tmp,'PHYXI_PORT':str(port)},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  try:
   base=f'http://127.0.0.1:{port}';opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
   for _ in range(100):
    try:opener.open(base+'/api/auth/info',timeout=1).close();break
    except OSError:time.sleep(.1)
   with sync_playwright() as p:
    browser=p.chromium.launch(channel='chrome',headless=True,args=['--no-proxy-server'])
    page=browser.new_page(viewport={'width':1440,'height':1050});errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.add_init_script(f"sessionStorage.setItem('phyxi-token','{TOKEN}')")
    headers={'Authorization':'Bearer '+TOKEN}
    def put(kind,id,data):
     response=page.request.put(base+'/api/catalog/'+kind+'/'+id,headers=headers,data={'name':id,'revision':0,'data':data});assert response.ok,response.text()
    model_fixture=pathlib.Path(tmp,'models','fixture.gguf')
    model_fixture.parent.mkdir()
    model_fixture.write_bytes(b'GGUF')
    put('models','model-a',{'model_name':'test-model','model_path':str(model_fixture),'source':None})
    put('runtimes','runtime-a',{'engine':'llama_cpu','max_model_len':512,'max_num_seqs':1,'gpu_memory_utilization':0.5,'tool_parser':'','reasoning_parser':'','verify_tools':False,'verify_images':False})
    put('images','image-a',{'engine':'vllm','reference':'vllm/vllm-openai:v0.11.0'})
    put('deployments','deploy-a',{'model':'model-a','runtime':'runtime-a','image':'','gpu_uuids':[],'port':18000})
    cfg=page.request.get(base+'/api/gateway',headers=headers).json()['config']
    put('gateways','gateway-a',{'deployment':'deploy-a','config':cfg})
    put('workspaces','workspace-a',{'deployment':'deploy-a','gateway':'gateway-a','credential_env':'TEST_API_KEY','generation':{'temperature':0.3,'max_tokens':64}})
    native_dir=pathlib.Path(tmp,'gateway')
    native_dir.mkdir(exist_ok=True)
    native_log=native_dir/'error.log'
    native_log.write_text('old-marker'+('x'*66000)+'\n[warn] recent marker\n')
    native=page.request.get(base+'/api/services/gateway/logs',headers=headers).json()
    assert native['source']=='native_gateway' and 'recent marker' in native['text'] and 'old-marker' not in native['text']
    assert page.request.get(base+'/api/services/access/logs',headers=headers).status==404
    assert page.request.get(base+'/api/services',headers=headers).json()=={'managed':False}
    service_info={'managed':True,'components':[{'name':'Nginx','container':'fixture-gateway','state':'running'}]}
    page.route('**/api/services',lambda r:r.fulfill(json=service_info))
    status={'state':'running','composition':{'id':'deploy-a','name':'deploy-a'}}
    page.route('**/api/status',lambda r:r.fulfill(json=status))
    page.route('**/api/gateways/*/readiness',lambda r:r.fulfill(json={'running':True,'certificate_ready':True,'self_signed':True,'deployment':'deploy-a','model_ready':True,'services_ready':True,'changed':False,'busy':False}))
    page.route('**/api/workspaces/*/credential',lambda r:r.fulfill(json={'configured':True,'initialized':True,'matches_draft':True,'enabled':True,'has_key':True}))
    page.route('**/api/workspaces/*/requests',lambda r:r.fulfill(json=[{'time':'2026-11-16T12:00:00Z','route':'/v1/chat/completions','status':200,'duration':1.2},{'time':'2026-11-16T12:01:00Z','route':'/v1/models','status':401,'duration':0.01}]))
    page.route('**/api/services/gateway/logs',lambda r:r.fulfill(json={'text':'gateway INFO ready\ngateway ERROR fixture failure\n<script>unsafe()</script>'}))
    model_reads=[]
    def model_log(r):model_reads.append(r.request.url);r.fulfill(json={'text':'model INFO generated'})
    page.route('**/api/logs',model_log)
    page.route('**/api/audit',lambda r:r.fulfill(json=[{'created':1794830400,'actor':'admin','source':'127.0.0.1','action':'PUT /catalog/gateways/gateway-a','status':200},{'created':1794830360,'actor':'admin','action':'POST /actions/gateway_start','status':202,'job_id':'job-gateway'},{'created':1794830300,'actor':'admin','action':'login','status':401}]))
    fixture_jobs=[{'id':'job-gateway','action':'gateway_start','status':'failed','step':'fixture failure','created':'2026-11-16T12:00:00Z','composition':{'kind':'gateways','id':'gateway-a','name':'gateway-a'}},{'id':'job-model','action':'start','status':'succeeded','step':'complete','created':'2026-11-16T11:00:00Z','composition':{'kind':'deployments','id':'deploy-a','name':'deploy-a'}}]
    page.route('**/api/jobs',lambda r:r.fulfill(json=fixture_jobs))
    page.route('**/api/jobs/*/events?tail=true',lambda r:r.fulfill(json=[{'message':'fixture task log'}]))
    # The catalog bundles and history requests only load when their views need them.
    paths=[]
    page.on('request',lambda request:paths.append(request.url.removeprefix(base)))
    page.goto(base+'/#deployments')
    expect(page.locator('#records')).to_contain_text('deploy-a')
    expect(page.locator('[data-view=deployments]')).to_have_attribute('aria-current','page')
    page.wait_for_timeout(3250)
    assert '/api/status' in paths
    assert not {'/api/presets','/api/jobs','/api/services','/ui/features/models.js','/ui/features/images.js','/server-monitor.js'} & set(paths),paths
    page.locator('[data-view=models]').click()
    expect(page.locator('#model-cards .model-card')).to_have_count(9)
    assert '/ui/features/models.js' in paths and '/ui/features/images.js' not in paths
    page.locator('[data-view=images]').click()
    expect(page.locator('#image-cards .engine-card')).to_have_count(3)
    assert '/ui/features/images.js' in paths and '/server-monitor.js' not in paths

    for asset in ['/login','/style.css','/select.css','/app.js','/server-monitor.js']:
     compressed=page.request.get(base+asset,headers={'Accept-Encoding':'gzip'})
     plain=page.request.get(base+asset,headers={'Accept-Encoding':'identity'})
     assert compressed.headers['content-encoding']=='gzip' and 'content-encoding' not in plain.headers
     assert compressed.body()==plain.body()
    bundled=base+'/ui/vendor/react-19.3.1.js'
    compressed=page.request.get(bundled,headers={'Accept-Encoding':'gzip'})
    identity=page.request.get(bundled,headers={'Accept-Encoding':'gzip;q=0'})
    assert compressed.headers['content-encoding']=='gzip'
    assert 'content-encoding' not in identity.headers
    assert compressed.text()==identity.text()
    assert 'immutable' in compressed.headers['cache-control']
    assert page.request.get(base+'/ui/unknown.js').status==404

    probes=[]
    def probe(route):
     probes.append(route.request.method)
     route.fulfill(json={'ok':True})
    page.route('**/api/ui-dedupe-probe',probe)
    page.evaluate("""async () => {
     const { createApi } = await import('/ui/core/api.js');
     const api = createApi({ headers: () => ({}), onUnauthorized: () => {} });
     await Promise.all([api('/ui-dedupe-probe'), api('/ui-dedupe-probe')]);
     await api('/ui-dedupe-probe');
    }""")
    assert probes==['GET','GET'],probes

    # Every catalog View action opens a standalone, reloadable detail route.
    for kind,id,detail in [('models','model-a','模型权重配置'),('images','image-a','推理引擎镜像配置'),('runtimes','runtime-a','基础参数')]:
     page.goto(base+'/#'+kind);expect(page.locator('#selection-panel')).not_to_be_visible()
     asset=kind in ('models','images')
     if asset:
      prefix={'models':'model','images':'image'}[kind]
      other={'model':'image','image':'model'}[prefix]
      expect(page.locator('#'+other+'-tabs')).not_to_be_visible()
      page.locator('#'+prefix+'-library-tab').click()
     page.get_by_role('button',name='查看详情',exact=True).click();expect(page.locator('#catalog-list')).not_to_be_visible();assert page.url.endswith('/'+id)
     expect(page.locator('#selection-panel')).to_contain_text(detail);page.reload();expect(page.locator('#selection-panel')).to_contain_text(detail)
     page.get_by_role('button',name='编辑配置',exact=True).click();page.locator('#record-form [type=submit]').click();expect(page.locator('#editor')).not_to_be_visible();assert page.url.endswith('/'+id)
     page.locator('#deployment-back').click();expect(page.locator('#catalog-list')).to_be_visible();expect(page.locator('#selection-panel')).not_to_be_visible()
     page.locator('#records .record-name').click();expect(page.locator('#catalog-list')).not_to_be_visible();page.go_back();expect(page.locator('#catalog-list')).to_be_visible()
    page.goto(base+'/#images/image-a');page.get_by_role('button',name='编辑配置',exact=True).click();page.locator('#delete-record').click();page.locator('#confirm-accept').click();expect(page.locator('#catalog-list')).to_be_visible();expect(page.locator('#selection-panel')).not_to_be_visible()
    page.goto(base+'/#runtimes/missing');expect(page.locator('#page-title')).to_have_text('配置不存在');expect(page.locator('#selection-panel')).not_to_be_visible();page.locator('#deployment-back').click();expect(page.locator('#catalog-list')).to_be_visible()
    page.goto(base+'/#gateways');expect(page.locator('#records')).to_contain_text('gateway-a');expect(page.locator('#managed-services')).not_to_be_visible()
    page.get_by_role('button',name='查看详情',exact=True).click();expect(page.locator('#detail-navigation')).to_be_visible()
    assert page.locator('.gateway-impact:visible,.gateway-maintenance:visible,#progress-log:visible').count()==0
    page.get_by_role('button',name='模型 API 接入',exact=True).click();expect(page.locator('#page-title')).to_have_text('模型 API 接入');expect(page.locator('#breadcrumb')).to_have_text('模型 API 接入')
    for value in ('服务模型名','test-model','部署实例','deploy-a','接入网关','gateway-a'):expect(page.locator('#records')).to_contain_text(value)
    page.locator('#create').click();expect(page.locator('#editor-title')).to_have_text('新建 API 项目');page.get_by_label('项目名称',exact=True).fill('新项目')
    for key in ('gateway','deployment'):
     field=page.locator('#record-form [name='+key+']');assert field.evaluate('el => el.required && el.validity.valueMissing')
    page.locator('#discard-editor').click()
    expect(page.locator('#selection-panel')).not_to_be_visible()
    page.get_by_role('button',name='查看详情',exact=True).click();expect(page.locator('#catalog-list')).not_to_be_visible();expect(page.locator('#detail-content')).to_contain_text('模型与网关')
    overview=page.locator('.project-overview')
    expect(overview.get_by_role('heading',name='test-model')).to_be_visible()
    expect(overview.get_by_role('link',name='deploy-a')).to_have_attribute('href','#deployments/deploy-a')
    expect(overview.get_by_role('link',name='gateway-a')).to_have_attribute('href','#gateways/gateway-a')
    expect(overview.get_by_role('link',name='查看调用记录')).to_have_attribute('href','#usage/workspace-a')
    expect(overview.get_by_role('link',name='打开开发者中心')).to_have_attribute('href',re.compile(r'/workspace/docs$'))
    overview.get_by_role('link',name='团队与成员').click()
    expect(page.get_by_role('button',name='新建团队')).to_be_visible()
    expect(page.get_by_role('button',name='导出客户端配置',exact=True)).not_to_be_visible()
    settings=page.get_by_role('link',name='请求参数',exact=True)
    settings.click()
    temp=page.locator('.request-settings [name=generation_temperature]')
    save=page.get_by_role('button',name='保存参数')
    expect(temp).to_have_value('0.3');expect(save).to_be_disabled()
    expect(page.get_by_label('试跑问题')).to_have_count(0)
    page.get_by_role('button',name='清空参数').click()
    save.click();expect(page.get_by_role('link',name='查看发布配置')).to_be_visible()
    page.reload();expect(temp).to_have_value('')
    temp.fill('0.3')
    page.locator('.request-settings [name=generation_max_tokens]').fill('64')
    page.locator('.request-settings summary').click()
    stops=page.get_by_label('停止序列',exact=True)
    stops.fill('invalid');save.click();expect(page.locator('.request-settings [role=status]')).to_contain_text('JSON')
    stops.fill('');save.click();expect(save).to_be_disabled()
    expect(page.get_by_role('link',name='查看发布配置')).to_be_visible()
    page.reload();expect(temp).to_have_value('0.3')
    page.get_by_role('link',name='模型试跑',exact=True).click()
    expect(page.locator('.request-settings')).to_have_count(0)
    trial=page.get_by_role('button',name='发送',exact=True);expect(trial).to_be_disabled();page.get_by_label('试跑问题').fill('本地试跑')
    page.route('**/api/workspaces/*/preview',lambda r:r.fulfill(json={'job':'trial','request':{'model':'test-model'}}))
    page.route('**/api/workspaces/*/preview/trial',lambda r:r.fulfill(json={'status':'succeeded','result':{'choices':[{'message':{'content':'测试回答'}}]}}))
    trial.click();expect(page.locator('.trial-panel')).to_contain_text('测试回答');page.get_by_text('请求与响应',exact=True).click();expect(page.locator('.trial-panel pre')).to_be_visible()
    page.get_by_role('link',name='团队',exact=True).click()
    expect(page.get_by_role('button',name='添加成员')).to_have_count(0)
    page.get_by_role('button',name='新建团队').click();page.get_by_label('团队名称').fill('研究组');page.get_by_role('button',name='创建',exact=True).click()
    expect(page.get_by_text('暂无成员',exact=True)).to_be_visible()
    page.get_by_role('button',name='项目权限').click();expect(page.get_by_role('dialog',name='项目权限').get_by_role('checkbox').first).to_be_checked()
    page.get_by_role('button',name='完成',exact=True).click()
    page.get_by_role('button',name='添加成员').click();page.get_by_label('成员姓名或工号').fill('ui-member');page.get_by_role('button',name='添加',exact=True).click()
    link=page.get_by_label('一次性激活链接（24 小时有效）')
    expect(link).to_be_visible();assert '#activate=' in link.input_value()
    first_link=link.input_value();page.get_by_role('button',name='完成',exact=True).click()
    member=page.get_by_role('row').filter(has_text='ui-member')
    expect(member).to_contain_text('待激活')
    member.get_by_role('button',name='生成激活链接').click();expect(link).to_be_visible()
    assert link.input_value()!=first_link
    page.get_by_role('button',name='完成',exact=True).click()
    member.get_by_role('button',name='管理成员').click()
    page.get_by_role('button',name='生成激活链接').click();assert link.input_value()!=first_link
    page.get_by_role('button',name='完成',exact=True).click()
    page.get_by_role('button',name='停用成员').click();page.locator('#confirm-accept').click()
    expect(page.get_by_role('button',name='启用成员')).to_be_visible()
    page.get_by_role('button',name='返回 研究组').click();expect(member).to_contain_text('已停用')
    page.get_by_role('button',name='返回团队列表').click();expect(page.get_by_role('row').filter(has_text='研究组')).to_contain_text('1')
    page.get_by_role('button',name='查看成员').click();expect(member).to_contain_text('已停用')
    member.get_by_role('button',name='管理成员').click();page.get_by_role('button',name='移出团队').click();page.locator('#confirm-accept').click()
    expect(page.get_by_text('暂无成员',exact=True)).to_be_visible()
    page.get_by_role('button',name='删除空团队').click();page.locator('#confirm-accept').click()
    expect(page.get_by_text('暂无团队',exact=True)).to_be_visible()
    page.get_by_role('link',name='接口文档',exact=True).click();expect(page.locator('#detail-content')).to_contain_text('test-model')
    page.get_by_role('button',name='Python',exact=True).click();expect(page.locator('#detail-content').locator('pre')).to_contain_text('import ')
    page.locator('summary',has_text='下载文档与客户端配置').click()
    with page.expect_download() as doc:page.get_by_role('button',name='下载 OpenAPI',exact=True).click()
    assert json.loads(pathlib.Path(doc.value.path()).read_text())['openapi']=='3.1.0'
    # Isolated historical requests exercise aggregation beyond the 100-row log page.
    now=int(time.time())
    with sqlite3.connect(pathlib.Path(tmp,'state.db')) as usage_db:
     usage_db.executemany("INSERT INTO api_requests(id,time,workspace,model,member,member_name,key_id,key_name,route,status,duration_ms,input_tokens,output_tokens,cached_tokens) VALUES(?,?,?,?,?,?,?,?,'/workspace/v1/chat/completions',200,12,?,?,?)",[
      (f'usage-{i}',now-(i%5)*86400,'workspace-a','test-model','member-1','研究员','key-1','开发密钥',100+i,10,None if i%2 else 20) for i in range(125)
     ]+[('missing-usage',now,'workspace-a','test-model','member-1','研究员','key-1','开发密钥',None,None,None)])
     usage_db.execute("UPDATE api_requests SET ttft_us=2000,decode_us=3000 WHERE id='usage-0'")
    agg=page.request.get(base+'/api/usage?group_by=model&workspace=workspace-a',headers=headers).json()
    t=agg['analytics']['totals']
    assert (len(agg['requests']),t['requests'],t['complete'],t['input_tokens'],t['output_tokens'],t['cached_tokens'])==(100,126,125,20250,1250,1260)
    assert (t['avg_ttft_ms'],t['ttft_samples'],t['generation_tps'],t['tps_samples'],t['p95_ms'])==(2,1,3000,1,12)
    assert (t['ttft_p50_ms'],t['ttft_p95_ms'],t['p50_ms'])==(2,2,12)
    assert sum(r['samples'] for r in agg['analytics']['lengths'])==126
    assert all(b['rpm']>0 for b in agg['analytics']['buckets'])
    assert sum(b['requests'] for b in agg['analytics']['buckets'])==126
    assert page.request.get(base+'/api/usage?group_by=key&model=other',headers=headers).json()['analytics']['totals']['input_tokens'] is None
    page.goto(base+'/#usage')
    expect(page.get_by_role('heading',name='Token 用量',exact=True)).to_be_visible()
    expect(page.locator('.usage-coverage')).to_contain_text('有 1 次请求的用量不完整')
    expect(page.locator('.usage-metrics')).to_contain_text('21,500')
    expect(page.locator('.usage-coverage')).to_contain_text('1 次请求')
    chart=page.get_by_role('slider');chart.focus();chart.press('Home');expect(chart).to_have_attribute('aria-valuenow','0')
    assert page.locator('.usage-plot path[stroke=none]').count()>0
    page.get_by_label('趋势指标').select_option(label='网关吞吐')
    expect(page.get_by_role('button',name='输出 Token/s',exact=True)).to_be_visible()
    page.get_by_label('趋势指标').select_option(label='首 Token 延迟')
    expect(page.get_by_role('button',name='P95 · ms',exact=True)).to_be_visible()
    page.locator('.usage-diagnostics summary').click();expect(page.locator('.usage-diagnostics')).to_contain_text('0–1,023')
    page.get_by_label('用量分组').select_option('key');expect(page.locator('.usage-breakdown')).to_contain_text('开发密钥')
    page.locator('.usage-logs summary').click();expect(page.get_by_role('heading',name='使用者汇总')).to_be_visible()
    page.get_by_role('button',name='下一页').click();expect(page.locator('.usage-logs table').last.locator('tbody tr')).to_have_count(26)
    expect(page.locator('.usage-metrics')).to_contain_text('21,500')
    page.get_by_label('统计时段').select_option('1');expect(page.locator('.usage-trend header')).to_contain_text('每小时')
    page.locator('.usage-extra summary').click()
    page.get_by_label('模型名称',exact=True).fill('no-matching-model')
    page.get_by_role('button',name='查询',exact=True).click();expect(page.locator('.usage-trend')).to_contain_text('没有推理请求')

    with sqlite3.connect(pathlib.Path(tmp,'state.db')) as usage_db:
     usage_db.executemany("INSERT INTO api_requests(id,time,model,route,status,reason,duration_ms,input_tokens,ttft_us) VALUES(?,?,'diagnostic-model','/workspace/v1/chat/completions',?,?,?,?,?)",[
      (f'category-{status}',now,status,reason,10,123,None) for status,reason in [(429,None),(499,None),(504,None),(502,'upstream_disconnected'),(503,'instance_offline'),(400,None)]
     ]+[(f'quantile-{i}',now,200,None,i,8192,i*1000) for i in range(1,21)])
    diagnostic=page.request.get(base+'/api/usage?group_by=model&model=diagnostic-model',headers=headers).json()['analytics']
    assert {row['category']:row['requests'] for row in diagnostic['errors']}==dict.fromkeys(('rate_limit','cancelled','timeout','upstream','service','client'),1)
    assert [(r['segment'],r['ttft_p50_ms'],r['ttft_p95_ms']) for r in diagnostic['lengths']]==[(2,10,19)]
    page.goto(base+'/#workspaces/workspace-a/export')
    expect(page.get_by_role('link',name='接口文档',exact=True)).to_have_attribute('aria-current','page')
    page.locator('summary',has_text='下载文档与客户端配置').click()
    with page.expect_download() as dl:page.get_by_role('button',name='导出客户端配置',exact=True).click()
    assert json.loads(pathlib.Path(dl.value.path()).read_text())['generation']['temperature']==0.3
    expect(page.locator('#selected-output')).not_to_be_visible()
    page.goto(base+'/#images');expect(page.locator('#image-sources-panel')).not_to_be_visible();page.locator('#image-settings').click();expect(page.locator('#image-sources-panel')).to_be_visible()
    page.locator('#image-source-mode').select_option('direct');page.locator('#image-sources-form [type=submit]').click();expect(page.locator('#image-source-result')).to_contain_text('已保存');page.locator('#image-sources-close').click();expect(page.locator('#image-settings')).to_contain_text('原始地址')
    page.goto(base+'/#operations');expect(page).to_have_url(base+'/#gateways')
    expect(page.get_by_role('button',name='服务维护',exact=True)).to_have_count(0)
    expect(page.locator('#operations-view')).to_have_count(0)
    expect(page.get_by_role('button',name='停止网关',exact=True)).to_have_count(0)
    page.goto(base+'/#gateways/gateway-a')
    page.get_by_role('button',name='停止网关',exact=True).click()
    expect(page.locator('#action-confirm')).to_contain_text('workspace-a');page.locator('#confirm-cancel').click()
    page.get_by_role('button',name='前往验收').click()
    expect(page.locator('#acceptance-target')).to_have_value('gateways/gateway-a')
    expect(page.locator('#publish-release')).to_be_enabled()
    sent=[]
    def acceptance(route):
     sent.append(route.request.url)
     fixture_jobs.insert(0,dict(fixture_jobs[0],id='acceptance-ui',action='publish',status='succeeded'))
     route.fulfill(json={'id':'acceptance-ui'})
    page.route('**/api/actions/publish?**',acceptance)
    page.locator('#publish-release').click()
    expect(page.locator('#publish-release')).to_be_enabled()
    assert sent==[base+'/api/actions/publish?kind=gateways&id=gateway-a']
    fixture_jobs.pop(0)
    page.locator('#acceptance-target').select_option('deployments/deploy-a')
    expect(page.locator('#publish-release')).to_be_hidden()
    expect(page.locator('#run-verification')).to_be_enabled()
    page.goto(base+'/#environment');page.locator('[data-monitor-tab=software]').click()
    expect(page.locator('#managed-services')).to_be_visible()
    expect(page.locator('#management-settings')).to_be_visible()
    page.goto(base+'/#logs/gateway');expect(page.locator('#log-output')).to_contain_text('gateway INFO');assert page.locator('#log-output script').count()==0
    page.get_by_role('button',name='错误 1').click();expect(page.locator('#log-output .error')).to_have_count(1)
    page.locator('#log-search').fill('ERROR');expect(page.locator('#log-output')).not_to_contain_text('INFO')
    page.locator('#log-options summary').click()
    with page.expect_download() as dl:page.locator('#log-download').click()
    assert pathlib.Path(dl.value.path()).read_text()=='gateway ERROR fixture failure'
    page.goto(base+'/#logs/requests/workspace-a')
    expect(page).to_have_url(base+'/#logs/calls/workspace-a')
    expect(page.locator('#log-object')).to_have_value('workspace-a')

    page.goto(base+'/#logs')
    expect(page.get_by_role('link',name='API 调用',exact=True)).to_have_attribute('aria-current','page')
    project_picker=page.get_by_role('combobox',name='API 项目',exact=True)
    expect(project_picker).to_be_visible()
    fits="""s=>{const c=getComputedStyle(s);return s.clientHeight+.5>=parseFloat(c.lineHeight)+parseFloat(c.paddingTop)+parseFloat(c.paddingBottom)
        && s.scrollWidth<=s.clientWidth+1 && s.scrollHeight<=s.clientHeight+1}"""
    assert project_picker.evaluate(fits),'Selected value must fit inside its field'
    if page.evaluate("CSS.supports('appearance','base-select')"):
     project_picker.focus();page.keyboard.press('Space')
     expect(project_picker.locator('option:checked')).to_be_visible()
     page.keyboard.press('ArrowDown');page.keyboard.press('Enter')
     expect(project_picker).to_have_value('workspace-a')
     page.set_viewport_size({'width':390,'height':844})
     old_label=project_picker.evaluate("s=>s.selectedOptions[0].textContent")
     project_picker.evaluate("s=>s.selectedOptions[0].textContent='视觉推理研发团队'.repeat(10)+'项目'")
     assert project_picker.evaluate(fits)
     project_picker.click()
     opt=project_picker.locator('option:checked').bounding_box()
     assert opt and opt['x']>=0 and opt['x']+opt['width']<=391
     page.keyboard.press('Escape')
     project_picker.evaluate("(s,label)=>s.selectedOptions[0].textContent=label",old_label)
     page.set_viewport_size({'width':1440,'height':1050})
     page.goto(base+'/#logs/calls')
    expect(page.locator('#log-chart')).to_be_visible()
    page.locator('#log-bars button').last.click()
    expect(page.locator('#log-rows .log-selected')).to_have_count(1)
    page.locator('#log-object').select_option('workspace-a')
    expect(page.locator('#log-rows')).to_contain_text('/workspace/v1/chat/completions')
    page.locator('#log-search').fill('missing-usage')
    expect(page.locator('#log-rows tbody tr')).to_have_count(1)
    page.locator('#log-rows .request-route').click()
    expect(page.locator('#request-fields dd').first).to_have_text('missing-usage')
    page.goto(base+'/#logs/calls/no-such-project')
    expect(page.locator('#log-empty')).to_contain_text('找不到此 API 项目')
    expect(page.locator('#log-rows tr')).to_have_count(0)
    page.goto(base+'/#logs/model/deploy-a');expect(page.locator('#log-output')).to_contain_text('model INFO')
    status['composition']['id']='foreign';before=len(model_reads);page.locator('#log-refresh').click();expect(page.locator('#log-empty')).to_contain_text('此部署没有运行中的实例');expect(page.get_by_role('button',name='查看最近启动任务')).to_be_visible();assert len(model_reads)==before;expect(page.locator('#log-output')).not_to_contain_text('model INFO')
    # A late response from the previous source must not replace the newly selected source.
    held=[];page.route('**/api/services/gateway/logs',lambda r:held.append(r))
    page.goto(base+'/#logs/gateway');expect(page.locator('#log-status')).to_contain_text('正在读取')
    status['composition']['id']='deploy-a'
    page.get_by_role('link',name='模型服务',exact=True).click()
    assert held;held.pop().fulfill(json={'text':'stale gateway response'})
    expect(page.locator('#log-output')).to_contain_text('model INFO');expect(page.locator('#log-output')).not_to_contain_text('stale')
    page.locator('#log-options summary').click();page.locator('#log-auto').check();page.wait_for_timeout(3300);expect(page.locator('#log-output')).to_contain_text('model INFO');page.locator('#log-auto').uncheck()
    start=len(paths)
    page.goto(base+'/#logs/access')
    expect(page).to_have_url(base+'/#logs/calls')
    expect(page.get_by_role('link',name='鉴权日志',exact=True)).to_have_count(0)
    expect(page.locator('#log-title')).to_have_text('最近 API 调用')
    assert '/api/services/access/logs' not in paths[start:]
    page.goto(base+'/#tasks');expect(page.locator('#jobs')).to_contain_text('gateway-a');page.locator('#job-area').select_option('gateway');expect(page.locator('#jobs')).not_to_contain_text('deploy-a');page.locator('#jobs button').click();expect(page.locator('#task-summary')).to_contain_text('gateway-a');page.locator('#job-state').select_option('succeeded');expect(page.locator('#jobs button')).to_have_count(0)
    # Visually hidden status labels in a long list must scroll with its rows.
    original_jobs=fixture_jobs[:]
    fixture_jobs.extend(dict(original_jobs[0],id=f'older-{i}') for i in range(28))
    page.set_viewport_size({'width':1920,'height':995})
    page.reload()
    expect(page.locator('#jobs .job')).to_have_count(30)
    expect(page.locator('#jobs .job').first).to_have_accessible_name(re.compile('失败'))
    assert page.evaluate("""()=>{
     const list=document.querySelector('#jobs'),panel=document.querySelector('.run-browser');
     const pageEnd=Math.max(innerHeight,scrollY+panel.getBoundingClientRect().bottom+
       parseFloat(getComputedStyle(document.querySelector('main')).paddingBottom));
     return list.scrollHeight>list.clientHeight && document.documentElement.scrollHeight<=pageEnd+1;
    }"""),'Only the task list should scroll through the remaining rows'
    fixture_jobs[:]=original_jobs
    page.set_viewport_size({'width':1440,'height':1050})
    page.locator('#operation-tabs a[href="#audit"]').click()
    expect(page.locator('[data-view=tasks]')).to_have_attribute('aria-current','page')
    expect(page.locator('#management-audit')).to_contain_text('admin')
    page.locator('#audit-result').select_option('accepted')
    page.locator('#management-audit summary').click()
    expect(page.locator('#management-audit')).to_contain_text('HTTP 202')
    page.get_by_role('link',name='查看对应任务').click()
    expect(page).to_have_url(base+'/#tasks/job-gateway')
    expect(page.locator('#task-summary')).to_contain_text('fixture failure')
    page.route('**/api/jobs/historical',lambda r:r.fulfill(json=dict(fixture_jobs[0],id='historical',step='older than list window')))
    page.goto(base+'/#tasks/historical');expect(page.locator('#task-summary')).to_contain_text('older than list window')
    page.goto(base+'/#tasks/unavailable');expect(page.locator('#task-summary')).to_contain_text('找不到这条任务')
    page.goto(base+'/#audit');page.locator('#audit-result').select_option('all')
    page.locator('#audit-search').fill('not-present');expect(page.locator('#management-audit')).to_contain_text('没有匹配')
    page.locator('#audit-search').fill('')

    # A short burst with a queue, followed by recovery. All samples are isolated browser fixtures.
    samples=[]
    for i,waiting in enumerate([0,1,2,3,5,7,6,4,3,2,1,0,0,0,1,2,3]):
     samples.append({'unix':now-15*(16-i),'owner':'fixture','running':2+waiting,'waiting':waiting,
      'queue_p95_ms':waiting*17,'ttft_p95_ms':43+waiting*35,'itl_p95_ms':8+waiting*2,
      'e2e_p95_ms':510+waiting*48,'output_tps':22 if i==16 else 24+waiting*4,'input_tps':73+waiting*11,
      'kv_percent':27+waiting*5,'prefix_hit_percent':75-waiting,'preemptions':0,
      'gpus':[{'index':0,'uuid':'test-gpu','utilization_percent':38+waiting*6,'power_w':65+waiting*9,'used_mib':4096,'temperature_c':48+waiting}]})
    page.route('**/api/deployments/deploy-a/performance',lambda r:r.fulfill(json={'error':None,'samples':samples}))
    page.goto(base+'/#deployments/deploy-a/performance')
    expect(page.get_by_role('heading',name='实例性能',exact=True)).to_be_visible()
    expect(page.locator('.engine-charts')).to_contain_text('22 Token/s')
    charts=page.locator('#detail-content .engine-chart')
    expect(charts).to_have_count(4)
    page.get_by_label('负载与吞吐指标').select_option('waiting')
    page.get_by_role('slider',name='负载与吞吐采样时间').press('Home')
    expect(charts.first.locator('.engine-reading strong')).to_have_text('0 个')
    expect(page.get_by_role('slider',name='GPU 设备采样时间')).to_have_attribute('aria-valuenow','0')
    page.get_by_role('button',name='模型服务监控',exact=True).click()
    expect(page.locator('#engine-history')).to_contain_text('22 Token/s')
    gpu_chart=page.locator('#engine-history figure').filter(has=page.get_by_role('heading',name='GPU 设备'))
    gpu_chart.get_by_role('combobox').select_option('test-gpu/power_w')
    expect(gpu_chart.locator('figcaption')).to_contain_text('92 W')
    page.route('**/performance?minutes=1440',lambda r:r.fulfill(json={'error':'实例未运行','samples':[]}))
    page.locator('#engine-window').select_option('1440')
    expect(page.locator('#engine-history')).to_contain_text('所选时段没有性能样本')
    expect(page.locator('#engine-history figure')).to_have_count(0)
    page.locator('#engine-window').select_option('60')
    expect(page.locator('#engine-history figure').first).to_be_visible()
    page.locator('#inference-tabs a[href="#usage"]').click()
    expect(page.locator('.usage-metrics')).to_contain_text('186,078')
    expect(page.locator('[data-view=inference]')).to_have_attribute('aria-current','page')
    put('deployments','deploy-offline',{'model':'model-a','runtime':'runtime-a','image':'','gpu_uuids':[],'port':18009})
    page.goto(base+'/#inference');page.reload()
    expect(page.locator('#engine-history')).to_contain_text('22 Token/s')
    page.locator('#engine-instance').select_option('deploy-offline')
    expect(page.locator('#engine-history')).to_contain_text('实例未运行')
    expect(page.locator('#engine-history figure')).to_have_count(0)
    expect(page.locator('#engine-history a')).to_have_attribute('href','#deployments/deploy-offline')
    evidence=ROOT/'.local-test';evidence.mkdir(exist_ok=True)
    page.screenshot(path=str(evidence/'inference-offline.png'),full_page=True)
    page.locator('#engine-instance').select_option('deploy-a')
    expect(page.locator('#engine-history figure').first).to_be_visible()
    for route,name in [('inference','inference-observability'),('usage','usage-analytics'),('logs/calls','operations-logs'),('logs/model/deploy-a','operations-service-logs'),('tasks/job-gateway','operations-task-detail'),('audit','operations-admin-audit'),('workspaces/workspace-a','workspace-overview'),('workspaces/workspace-a/docs','workspace-api-docs'),('workspaces/workspace-a/members','workspace-members'),('workspaces/workspace-a/generation','workspace-generation'),('images','image-source-setting')]:
     page.goto(base+'/#'+route);page.wait_for_timeout(300);page.screenshot(path=str(evidence/(name+'.png')),full_page=True)
    page.set_viewport_size({'width':390,'height':844});page.goto(base+'/#logs/model/deploy-a');expect(page.locator('#log-output')).to_contain_text('model INFO');assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1');page.screenshot(path=str(evidence/'operations-logs-mobile.png'),full_page=True)
    page.goto(base+'/#logs/calls');expect(page.locator('#log-chart')).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    page.locator('#log-bars button').last.press('Home')
    expect(page.locator('#request-inspector')).to_be_visible()
    page.goto(base+'/#usage');expect(page.locator('.usage-graph')).to_be_visible();assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    page.goto(base+'/#inference');expect(page.locator('#engine-history figure').first).to_be_visible()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    assert page.locator('#engine-history figure').first.bounding_box()['x']==page.locator('#engine-history figure').nth(1).bounding_box()['x']
    page.screenshot(path=str(evidence/'inference-observability-mobile.png'),full_page=True)
    page.goto(base+'/#usage');expect(page.locator('.usage-graph')).to_be_visible()
    page.screenshot(path=str(evidence/'usage-analytics-mobile.png'),full_page=True)
    for route,marker in [('tasks/job-gateway','#task-summary .heading'),('audit','.audit-day summary')]:
     page.goto(base+'/#'+route);expect(page.locator(marker).first).to_be_visible()
     assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),route
    for subpage in ('', '/members', '/generation', '/trial', '/docs'):
     page.goto(base+'/#workspaces/workspace-a'+subpage)
     expect(page.locator('#detail-content')).to_be_visible()
     if not subpage:
      expect(page.locator('.published-endpoint')).to_be_visible()
      page.screenshot(path=str(evidence/'workspace-overview-mobile.png'),full_page=True)
     assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),subpage
    assert not errors,errors
    browser.close();print('PASS: separate detail routes, CSR destination, global image setting, scoped logs/search/download/refresh/race/error, gateway detail controls and acceptance targets, task filters, audit, desktop/mobile')
  finally:proc.terminate();proc.wait(timeout=10)
if __name__=='__main__':main()
