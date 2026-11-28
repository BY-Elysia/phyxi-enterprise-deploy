#!/usr/bin/env python3
"""Optional real Chrome regression; requires Python Playwright, no frontend build."""
import os
import pathlib
import socket
import subprocess
import tempfile
import time
import urllib.request
from playwright.sync_api import sync_playwright, expect

ROOT = pathlib.Path(__file__).resolve().parents[1]

def main():
    with tempfile.TemporaryDirectory(prefix='phyxi-certificate-ui-') as temporary:
        state = pathlib.Path(temporary)
        (state/'token').write_text('11111111-1111-4111-8111-111111111111')
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0));port=sock.getsockname()[1]
        proc=subprocess.Popen([str(ROOT/'target/release/phyxi-console')],env={**os.environ,'PHYXI_STATE_DIR':temporary,'PHYXI_PORT':str(port)},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        def openssl(*args):
            subprocess.run(['openssl',*map(str,args)],check=True,capture_output=True)
        try:
            base=f'http://127.0.0.1:{port}'
            opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
            for _ in range(100):
                try:opener.open(base+'/api/auth/info',timeout=1).close();break
                except OSError:time.sleep(.1)
            with sync_playwright() as playwright:
                browser=playwright.chromium.launch(channel='chrome',headless=True,args=['--no-proxy-server'])
                page=browser.new_page(viewport={'width':1440,'height':1050})
                errors=[];page.on('pageerror',lambda error:errors.append(str(error)))
                page.add_init_script("sessionStorage.setItem('phyxi-token','11111111-1111-4111-8111-111111111111')")
                page.goto(base+'/#gateways')
                page.locator('#create').click()
                page.locator('[name=record_name]').fill('网关证书浏览器测试')
                page.locator('[name=domain]').fill('gateway.example.test')
                page.locator('[name=bind_ip]').fill('0.0.0.0')
                expect(page.locator('[name=tls_mode]')).to_have_value('enterprise')
                assert page.locator('[name=cert_file],[name=key_file],[name=ca_file]').count()==0
                page.locator('#record-form button[type=submit]').click()
                expect(page.locator('#editor')).not_to_be_visible()
                expect(page.locator('#gateway-workflow')).to_contain_text('先配置证书')
                assert page.locator('#gateway-workflow .primary').count()==1
                page.get_by_role('button',name='配置证书',exact=True).click()
                expect(page.locator('#certificate-mode')).to_have_value('letsencrypt')
                expect(page.locator('#public-ca-guide')).to_be_visible()
                expect(page.locator('#certificate-form [name=ca]')).to_be_hidden()
                expect(page.locator('#certificate-form [name=private_key]')).to_be_visible()
                expect(page.locator('#csr-section')).to_be_hidden()
                page.locator('#certificate-mode').select_option('csr')
                expect(page.locator('#csr-status')).to_contain_text('尚未生成 CSR')
                page.locator('#csr-form [name=organization]').fill('Browser Test Company')
                page.locator('#csr-form [name=ips]').fill('127.0.0.1')
                page.locator('#csr-form button[type=submit]').click()
                expect(page.locator('#csr-download')).to_be_enabled()
                with page.expect_download() as download:
                    page.locator('#csr-download').click()
                csr=state/'downloaded.csr';download.value.save_as(csr)
                openssl('req','-in',csr,'-verify','-noout')
                ca=state/'ca.pem';key=state/'ca.key';signed=state/'signed.pem';ext=state/'ext'
                openssl('req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',ca,'-days','1','-subj','/CN=Browser Test CA','-addext','basicConstraints=critical,CA:TRUE')
                ext.write_text('subjectAltName=DNS:gateway.example.test,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n')
                openssl('x509','-req','-in',csr,'-CA',ca,'-CAkey',key,'-CAcreateserial','-out',signed,'-days','1','-extfile',ext)
                page.locator('#certificate-form [name=certificate]').set_input_files(signed)
                page.locator('#certificate-form [name=ca]').set_input_files(ca)
                assert not page.locator('#certificate-form [name=private_key]').is_visible()
                assert page.locator('#certificate-activate,#certificate-apply').count()==0
                page.locator('#certificate-form button[type=submit]').click()
                expect(page.locator('#certificate-status')).to_contain_text('当前配置证书校验通过')
                # Existing-key import errors are visible; valid server key remains on server in normal CSR flow.
                page.locator('#certificate-mode').select_option('import')
                expect(page.locator('#certificate-form [name=private_key]')).to_be_visible()
                expect(page.locator('#csr-section')).not_to_be_visible()
                page.locator('#certificate-form [name=certificate]').set_input_files(signed)
                page.locator('#certificate-form [name=ca]').set_input_files(ca)
                page.locator('#certificate-form [name=private_key]').set_input_files(key)
                page.locator('#certificate-form button[type=submit]').click()
                expect(page.locator('#certificate-error')).to_contain_text('证书与私钥不匹配')
                managed_key=next((state/'certificates').glob('*/server.csr')).with_name('server.key')
                page.locator('#certificate-mode').select_option('letsencrypt')
                expect(page.locator('#certificate-form [name=ca]')).to_be_hidden()
                page.locator('#certificate-form [name=private_key]').set_input_files(managed_key)
                page.locator('#certificate-form button[type=submit]').click()
                expect(page.locator('#certificate-error')).not_to_be_empty()
                expect(page.locator('#certificate-status')).to_contain_text('当前配置证书校验通过')
                page.locator('#certificate-mode').select_option('import')
                page.locator('#certificate-form [name=private_key]').set_input_files(managed_key)
                page.locator('#certificate-form button[type=submit]').click()
                expect(page.locator('#certificate-error')).to_be_empty()
                expect(page.locator('#certificate-status')).to_contain_text('当前配置证书校验通过')
                expect(page.locator('#certificate-form button[type=submit]')).to_be_enabled()
                page.locator('#certificate-close').click()
                page.get_by_role('button',name='编辑入口配置',exact=True).click()
                page.locator('#record-form button[type=submit]').click()
                expect(page.locator('#editor')).not_to_be_visible()
                page.get_by_role('button',name='编辑入口配置',exact=True).click()
                page.locator('[name=domain]').fill('uncovered.example.test')
                page.locator('#record-form button[type=submit]').click()
                expect(page.locator('#editor')).not_to_be_visible()
                expect(page.locator('#gateway-workflow')).to_contain_text('需要重新签发证书')
                expect(page.locator('#gateway-workflow .primary')).to_have_text('重新申请 / 导入证书')
                page.get_by_role('button',name='编辑入口配置',exact=True).click()
                page.locator('[name=domain]').fill('gateway.example.test')
                page.locator('#record-form button[type=submit]').click()
                expect(page.locator('#editor')).not_to_be_visible()
                page.get_by_role('link',name='入口配置与生效说明').click()
                expect(page.locator('#gateway-workflow')).to_contain_text('无需重新签发证书')
                page.get_by_role('link',name='总览',exact=True).click()
                page.reload()
                page.get_by_role('link',name='证书管理',exact=True).click()
                page.locator('#certificate-mode').select_option('csr')
                expect(page.locator('#csr-download')).to_be_enabled()
                expect(page.locator('#certificate-status')).to_contain_text('当前配置证书校验通过')
                evidence=ROOT/'.local-test';evidence.mkdir(exist_ok=True)
                page.locator('#certificate-editor').evaluate('(e)=>e.scrollTop=0')
                page.screenshot(path=str(evidence/'certificates-desktop.png'))
                page.set_viewport_size({'width':390,'height':844})
                page.locator('#certificate-editor').evaluate('(e)=>e.scrollTop=0')
                page.screenshot(path=str(evidence/'certificates-mobile.png'))
                assert page.locator('#certificate-editor').evaluate('(e)=>e.scrollWidth<=e.clientWidth+1')
                page.locator('#certificate-close').click()
                expect(page.locator('#gateway-workflow')).to_contain_text('准备完成')
                # UI state matrix is a browser fixture; it makes no claims of running a GPU or gateway.
                simulated={'certificate_ready':True,'self_signed':False,'deployment':'demo','model_ready':True,'services_ready':True,'running':False,'other_running':False,'changed':False,'online_apply':True,'busy':False}
                page.route('**/api/gateways/*/readiness',lambda route:route.fulfill(json=simulated))
                cases=[({},None),({'model_ready':False},'前往启动模型'),({'model_ready':True,'services_ready':False},'准备服务'),({'services_ready':True,'running':True,'changed':True},'使新配置生效（无需重启）'),({'changed':False},'前往验收'),({'changed':True,'online_apply':False},None),({'busy':True},None),({'busy':False,'other_running':True,'running':False},'返回入口列表')]
                for change,label in cases:
                    simulated.update(change);page.reload()
                    expect(page.locator('#gateway-workflow')).to_be_visible()
                    if label:expect(page.locator('#gateway-workflow .primary')).to_have_text(label)
                    else:expect(page.locator('#gateway-workflow .primary')).to_have_count(0)
                    expect(page.locator('#selected-actions').get_by_role('button',name='停止网关' if simulated['running'] else '启动网关',exact=True)).to_be_visible()
                    assert '→' not in page.locator('#selected-info').inner_text()
                    assert '其他入口运行中' not in page.locator('#gateway-workflow').inner_text()
                simulated.update(other_running=False,running=True,changed=True,online_apply=True)
                page.set_viewport_size({'width':1440,'height':1050});page.reload()
                expect(page.locator('#gateway-workflow .primary')).to_have_text('使新配置生效（无需重启）')
                page.screenshot(path=str(evidence/'gateway-guided-desktop.png'))
                page.set_viewport_size({'width':390,'height':844})
                page.screenshot(path=str(evidence/'gateway-guided-mobile.png'))
                assert page.locator('#gateway-workflow').evaluate('(e)=>e.scrollWidth<=e.clientWidth+1')
                # Detail controls route to the selected gateway only; network mutations are mocked here.
                page.set_viewport_size({'width':1440,'height':1050})
                page.goto(base+'/#gateways')
                row=page.locator('#records .resource-card').filter(has_text='网关证书浏览器测试')
                expect(row.locator('.gateway-list-state')).to_contain_text('运行中')
                expect(row.get_by_role('button',name='停止网关',exact=True)).to_have_count(0)
                row.get_by_role('button',name='查看详情',exact=True).click()
                detail=page.locator('#selection-panel')
                calls=[]
                def action_route(route):
                    calls.append(route.request.url)
                    if '/gateway_stop?' in route.request.url:simulated.update(running=False,changed=False)
                    elif '/gateway_start?' in route.request.url:simulated.update(running=True)
                    elif '/gateway_apply?' in route.request.url:simulated.update(changed=False)
                    route.fulfill(json={'id':'ui-action-fixture'})
                page.route('**/api/actions/**',action_route)
                detail.get_by_role('button',name='停止网关',exact=True).click()
                expect(page.locator('#action-confirm')).to_be_visible()
                assert not calls
                page.locator('#confirm-accept').click()
                expect(detail.get_by_role('button',name='启动网关',exact=True)).to_be_enabled()
                detail.get_by_role('button',name='启动网关',exact=True).click()
                expect(detail.get_by_role('button',name='停止网关',exact=True)).to_be_enabled()
                assert len(calls)==2 and '/gateway_stop?' in calls[0] and '/gateway_start?' in calls[1]
                simulated.update(changed=True)
                page.reload();expect(detail.get_by_role('button',name='使新配置生效（无需重启）',exact=True)).to_be_visible()
                page.screenshot(path=str(evidence/'gateway-actions-desktop.png'))
                detail.get_by_role('button',name='使新配置生效（无需重启）',exact=True).click()
                expect(detail.get_by_role('button',name='使新配置生效（无需重启）',exact=True)).to_have_count(0)
                assert '/gateway_apply?' in calls[-1]
                simulated.update(running=False,other_running=True)
                page.reload();expect(detail.get_by_role('button',name='启动网关',exact=True)).to_be_disabled()
                expect(detail).to_contain_text('当前入口暂时无法启动')
                simulated.update(other_running=False,certificate_ready=False,impact={'kind':'certificate_reissue','title':'需要重新签发证书','application':'start','application_message':'启动时生效','certificate_message':'证书未覆盖新地址','changes':[]})
                page.reload();expect(detail).to_contain_text('需要重新签发证书')
                expect(detail.get_by_role('button',name='启动网关',exact=True)).to_be_disabled()
                expect(page.locator('#gateway-workflow')).to_contain_text('需要重新签发证书')
                expect(page.locator('#gateway-workflow .primary')).to_have_text('重新申请 / 导入证书')
                assert not errors,errors
                browser.close()
                print('PASS: browser creates enterprise draft without paths, generates/downloads CSR, uploads CA-signed certificate, rejects wrong private key, imports existing key, preserves certificate when editing and reloads CSR; desktop/mobile layouts; no JS errors')
        finally:
            proc.terminate();proc.wait(timeout=10)

if __name__=='__main__':main()
