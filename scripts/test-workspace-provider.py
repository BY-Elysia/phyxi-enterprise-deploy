#!/usr/bin/env python3
"""Exercise the public TLS API, admin API, old clients and offline model selection locally."""

import argparse
import shutil
import json
import hashlib
import secrets
import os
from pathlib import Path
import socket
import sqlite3
import ssl
import subprocess
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


def port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--nginx", required=True, type=Path)
    p.add_argument("--opencode", type=Path)
    p.add_argument("--browser", action="store_true")
    p.add_argument("--screenshots", type=Path, help="Save member portal browser previews")
    p.add_argument("--llama", type=Path)
    p.add_argument("--model", type=Path)
    args = p.parse_args()
    with tempfile.TemporaryDirectory(prefix="phyxi-workspace-") as tmp:
        root = Path(tmp)
        state = root / "state"
        if args.llama or args.model:
            assert (
                args.llama and args.model and args.model.stat().st_size < 200 * 1024**2
            )
            llama = args.llama
            model = args.model
        else:
            model = root / "model.gguf"
            model.write_bytes(b"GGUF")
            llama = root / "llama-server"
            shutil.copyfile(ROOT / "scripts/fixtures/llama_server.py", llama)
            llama.chmod(0o755)
        admin_port, gw_port, model_port = [port() for _ in range(3)]
        env = dict(
            os.environ,
            PHYXI_STATE_DIR=str(state),
            PHYXI_PORT=str(admin_port),
            PHYXI_LLAMA_SERVER=str(llama.resolve()),
            PHYXI_NGINX=str(args.nginx.resolve()),
            PHYXI_BAD_RESPONSE=str(root / "bad"),
            PHYXI_FIXTURE_STREAM_USAGE="1",
            PHYXI_DOCKER_HOST="unix://" + str(root / "absent.sock"),
        )
        admin = f"http://127.0.0.1:{admin_port}/api"
        base = f"https://localhost:{gw_port}/workspace"
        op = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def req(url, key=None, body=None, method=None, expect=200):
            h = {"Content-Type": "application/json"}
            if key:
                h["Authorization"] = "Bearer " + key
            request = urllib.request.Request(
                url,
                headers=h,
                data=json.dumps(body).encode() if body is not None else None,
                method=method,
            )
            try:
                r = op.open(request, timeout=30)
            except urllib.error.HTTPError as err:
                r = err
            with r:
                raw = r.read()
                assert r.status == expect, (url, r.status, raw[:450])
                return (
                    json.loads(raw)
                    if "application/json" in r.headers.get("Content-Type", "")
                    else raw
                )

        def ac(path, *a, **kw):
            return req(admin + path, token, *a, **kw)

        def put(kind, id, data, revision=0):
            return ac(
                "/catalog/" + kind + "/" + id,
                {"name": id, "revision": revision, "data": data},
                "PUT",
            )

        def task(name, kind, id):
            job = ac(
                "/actions/" + name + "?kind=" + kind + "&id=" + id,
                method="POST",
                expect=202,
            )["id"]
            for _ in range(200):
                row = next(x for x in ac("/jobs") if x["id"] == job)
                if row["status"] != "running":
                    assert row["status"] == "succeeded", (name, row["step"])
                    return
                time.sleep(0.1)
            raise AssertionError(name + " timeout")

        log = (root / "console.log").open("w")
        proc = subprocess.Popen(
            [ROOT / "target/debug/phyxi-console"], env=env, stdout=log, stderr=log
        )
        try:
            for _ in range(100):
                try:
                    token = (state / "token").read_text().strip()
                    cfg = ac("/config")
                    break
                except OSError:
                    time.sleep(0.1)
            else:
                raise RuntimeError("control plane startup failed")
            put(
                "models",
                "weights",
                {
                    "model_name": "workspace-model",
                    "model_path": str(model.resolve()),
                    "source": None,
                },
            )
            params = {
                k: cfg[k]
                for k in (
                    "engine",
                    "max_model_len",
                    "max_num_seqs",
                    "gpu_memory_utilization",
                    "tool_parser",
                    "reasoning_parser",
                    "verify_tools",
                    "verify_images",
                )
            }
            params.update(engine="llama_cpu", max_model_len=2048, max_num_seqs=1)
            put("runtimes", "cpu", params)
            dep = {
                "model": "weights",
                "runtime": "cpu",
                "image": "",
                "gpu_uuids": [],
                "port": model_port,
            }
            for id in ["a", "b"]:
                put("deployments", id, dep)
            gc = ac("/gateway")["config"]
            gc["port"] = gw_port
            put("gateways", "entrance", {"deployment": "", "config": gc})
            w = {
                "deployment": "a",
                "gateway": "entrance",
                "credential_env": "WORKSPACE_TEST_KEY",
                "generation": {"temperature": 0, "max_tokens": 24},
            }
            put("workspaces", "dev", w)
            teams = "/workspaces/dev/teams"
            ac("/workspaces/dev/invitations", {"member":"nobody"}, expect=400)
            team = ac(teams, {"name":"Research"})["id"]
            people = teams + "/" + team + "/members"
            alice_id = ac(people, {"name":"alice"})["id"]
            bob_id = ac(people, {"name":"bob"})["id"]
            ac(people, {"name":"alice"}, expect=400)
            other = ac(teams, {"name":"Support"})["id"]
            other_alice = ac(teams + "/" + other + "/members", {"name":"alice"})["id"]
            assert other_alice != alice_id
            alice = ac(
                "/workspaces/dev/members", {"member": alice_id, "label": "editor"}
            )["key"]
            bob = ac("/workspaces/dev/members", {"member": bob_id, "label": "editor"})
            put("workspaces", "ops", {**w, "deployment": "b"})
            ops_team = ac("/workspaces/ops/teams", {"name":"Operations"})["id"]
            ops_member = ac("/workspaces/ops/teams/"+ops_team+"/members", {"name":"alice"})["id"]
            ac("/workspaces/dev/invitations", {"member":ops_member},expect=400)
            second_scope = ac(
                "/workspaces/ops/members", {"member": ops_member, "label": "ops-editor"}
            )["key"]
            ac(
                "/workspaces/dev/members",
                {
                    "member": alice_id,
                    "label": "expired",
                    "expires": int(time.time()) - 1,
                },
                expect=400,
            )
            task("gateway_start", "gateways", "entrance")
            ca = state / "gateway/ca.pem"
            # An empty trust store must reject the certificate served by this listener.
            untrusted = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            with socket.create_connection(("127.0.0.1", gw_port), timeout=3) as sock:
                try:
                    untrusted.wrap_socket(sock, server_hostname="localhost").close()
                except ssl.SSLCertVerificationError:
                    pass
                else:
                    raise AssertionError("gateway accepted without trusting its test CA")
            op = urllib.request.build_opener(
                urllib.request.ProxyHandler({}),
                urllib.request.HTTPSHandler(
                    context=ssl.create_default_context(cafile=str(ca))
                ),
            )
            invite=ac('/workspaces/dev/invitations',{'member':other_alice})
            assert invite['member']==other_alice
            invitation=invite['url'].split('#invite=')[1]
            req(base+'/v1/models',invitation,expect=401)
            generated='pw_'+secrets.token_hex(32)
            digest={'digest':hashlib.sha256(generated.encode()).hexdigest()}
            req(base+'/keys',invitation,{**digest,'label':'长'*60},expect=400)
            req(base+'/keys',invitation,digest,expect=201)
            assert any(r['id']==invite['id'] and r['label']=='个人密钥' for r in ac('/workspaces/dev/members'))
            req(base+'/keys',invitation,digest,expect=401)
            req(base+'/v1/models',generated)
            assert any(r['member']==other_alice and r['team_name']=='Support' for r in ac('/usage')['members'])
            req(base.removesuffix('/workspace')+'/v1/models',generated,expect=404)
            ac(teams+'/'+other,method='DELETE',expect=409)
            ac(people+'/'+other_alice,method='DELETE',expect=404)
            req(base+'/v1/models',generated)
            ac(teams+'/'+other+'/members/'+other_alice,method='DELETE')
            ac(teams+'/'+other,method='DELETE')
            req(base+'/v1/models',generated,expect=401)
            req(base+'/v1/models',alice)
            assert any(r['member']==other_alice and r['member_name']=='alice' and r['team_name']=='Support' for r in ac('/usage')['requests'])
            if args.browser:
                from playwright.sync_api import expect, sync_playwright
                browser_member=ac(people,{'name':'browser-user'})['id']
                activation='/workspaces/dev/members/'+browser_member+'/activation'
                expired_link=ac(activation,{},'POST')['url']
                url=ac(activation,{},'POST')['url']
                login={'login':'developer-one','password':'local-test-password'}
                with sync_playwright() as playwright:
                    browser=playwright.chromium.launch(channel='chrome',args=['--no-proxy-server'])
                    page=browser.new_page(ignore_https_errors=True)
                    def capture(name):
                        if args.screenshots:
                            args.screenshots.mkdir(parents=True, exist_ok=True)
                            page.screenshot(path=args.screenshots / (name + ".png"), full_page=True)
                    api=page.request
                    def portal(action,data):
                        return api.post(base+'/portal/'+action,data=data,headers={'X-Phyxi-Portal':'1'})
                    assert portal('login',{**login,'activation':expired_link.split('#activate=')[1]}).status==400
                    page.goto(url)
                    page.get_by_label('登录名').fill(login['login'])
                    page.get_by_label('密码',exact=True).fill(login['password'])
                    page.get_by_role('button',name='激活并登录').click()
                    expect(page.get_by_role('button',name='创建 API Key')).to_be_visible()
                    assert portal('login',{**login,'activation':url.split('#activate=')[1]}).status==400
                    assert api.get(base+'/portal/me').json()['projects'][0]['member']==browser_member
                    assert api.post(base+'/portal/revoke-key',data={'id':bob['id']}).status==403
                    assert portal('revoke-key',{'id':bob['id']}).status==403
                    assert portal('project',{'workspace':'dev','member':bob_id}).status==403
                    own={'workspace':'dev','member':browser_member,'days':7}
                    assert portal('usage',{**own,'member':bob_id}).status==403
                    assert portal('usage',own).json()['recent']==[]
                    page.get_by_role('button',name='我的调用').click()
                    expect(page.get_by_role('heading',name='推理性能')).to_be_visible()
                    page.get_by_role('button',name='接口文档').click()
                    expect(page.get_by_role('heading',name='模型 API 快速开始')).to_be_visible()
                    docs_tab = page.get_by_role('button',name='接口文档')
                    expect(docs_tab).to_have_attribute('aria-current','page')
                    expect(page.get_by_role('button', name='curl')).to_have_attribute('aria-pressed', 'true')
                    capture('docs')
                    page.get_by_role('button',name='我的密钥').click()
                    for label in ('OpenCode','评测脚本'):
                        page.get_by_role('button',name='创建 API Key').click()
                        page.get_by_label('名称（可选）').fill(label)
                        with page.expect_request(lambda r:r.url.endswith('/portal/create-key')) as exchange:
                            page.get_by_role('button',name='创建',exact=True).click()
                        secret=page.get_by_label('密钥仅显示一次')
                        expect(secret).to_be_visible();key=secret.input_value()
                        payload=json.loads(exchange.value.post_data)
                        assert key not in exchange.value.post_data and payload['digest']==hashlib.sha256(key.encode()).hexdigest()
                        if label=='OpenCode': browser_key=key
                        page.get_by_role('button',name='完成',exact=True).click()
                        expect(page.get_by_role('cell',name=label,exact=True)).to_be_visible()
                    page.on('dialog',lambda d:d.accept())
                    page.get_by_role('row').filter(has_text='评测脚本').get_by_role('button',name='撤销').click()
                    expect(page.get_by_role('cell',name='已撤销')).to_be_visible()
                    req(base+'/v1/chat/completions',browser_key,{'model':'workspace-model','messages':[{'role':'user','content':'hello'}]},expect=503)
                    personal=portal('usage',own).json()
                    assert len(personal['recent'])==personal['totals']['requests']==1
                    assert personal['recent'][0]['ttft_us'] is None
                    capture('keys')
                    page.set_viewport_size({'width':390,'height':844})
                    expect(page.get_by_role('cell',name='OpenCode',exact=True)).to_be_visible()
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                    capture('keys-mobile')
                    docs_tab.click()
                    expect(page.get_by_role('heading',name='模型 API 快速开始')).to_be_visible()
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                    page.set_viewport_size({'width':1280,'height':720})
                    req(base+'/v1/models',key,expect=401)
                    ac('/workspaces/ops/grants/'+team,method='PUT')
                    page.reload();expect(page.get_by_label('团队 / API 项目')).to_be_visible()
                    assert len(api.get(base+'/portal/me').json()['projects'])==2
                    assert any(row['id']=='ops' and row['granted'] for row in ac('/teams/'+team+'/projects'))
                    another='pw_'+secrets.token_hex(32)
                    assert portal('create-key',{'workspace':'ops','member':browser_member,'digest':hashlib.sha256(another.encode()).hexdigest(),'suffix':another[-4:]}).ok
                    assert req(base+'/docs',another)['instance']=='b'
                    ac('/workspaces/ops/grants/'+team,method='DELETE')
                    assert portal('usage',{**own,'workspace':'ops'}).status==403
                    req(base+'/v1/models',another,expect=401);req(base+'/v1/models',browser_key)
                    assert portal('project',{'workspace':'ops','member':browser_member}).status==403
                    page.get_by_role('button',name='退出',exact=True).click()
                    expect(page.get_by_role('button',name='登录',exact=True)).to_be_visible()
                    capture('login')
                    assert api.get(base+'/portal/me').status==401
                    page.get_by_label('登录名').fill(login['login']);page.get_by_label('密码',exact=True).fill(login['password'])
                    page.get_by_role('button',name='登录',exact=True).click()
                    expect(page.get_by_role('cell',name='OpenCode',exact=True)).to_be_visible()
                    # An existing account can accept a second team's invitation only with its password.
                    new_member=ac('/workspaces/ops/teams/'+ops_team+'/members',{'name':'developer-one'})['id']
                    invitation=ac('/workspaces/ops/members/'+new_member+'/activation',{},'POST')['url'].split('#activate=')[1]
                    assert portal('login',{**login,'password':'incorrect','activation':invitation}).status==401
                    assert portal('login',{**login,'activation':invitation}).ok
                    memberships=api.get(base+'/portal/me').json()['projects']
                    assert {p['member'] for p in memberships}=={browser_member,new_member}
                    ac('/workspaces/ops/members/'+new_member,method='DELETE')
                    assert [p['member'] for p in api.get(base+'/portal/me').json()['projects']]==[browser_member]
                    req(base+'/v1/models',browser_key)
                    member_session=page.context.storage_state()
                    browser.close()
                print('PASS: member activation, login, private key lifecycle, project grants, offline docs and logout over HTTPS')
            assert req(base + "/v1/models", alice)["data"][0]["id"] == "workspace-model"
            assert req(base + "/docs", alice)["status"] == "instance_offline"
            assert req(base + "/openapi.json", alice)["openapi"] == "3.1.0"
            body = {
                "model": "workspace-model",
                "messages": [{"role": "user", "content": "Hello"}],
                "max_tokens": 12,
            }
            assert (
                req(base + "/v1/chat/completions", alice, body, expect=503)["error"][
                    "code"
                ]
                == "instance_offline"
            )
            req(base + "/v1/models", "invalid", expect=401)
            task("start", "deployments", "a")
            if args.llama:
                metrics=ac('/deployments/a/performance')
                assert metrics['error'] is None and metrics['samples'][-1]['waiting'] is not None,metrics
                assert ac('/deployments/b/performance')['error']
                day=ac('/deployments/a/performance?minutes=1440')
                assert ac('/deployments/a/performance?minutes=1440&since=9999999999')['samples']==[]
                assert day['minutes']==1440 and day['samples'][-1]['owner']==metrics['samples'][-1]['owner']
            if args.browser:
                assert req(base+"/v1/chat/completions", browser_key, body)["choices"]
            assert req(base + "/docs", second_scope)["instance"] == "b"
            req(base + "/v1/chat/completions", second_scope, body, expect=503)
            req(
                base + "/v1/chat/completions",
                alice,
                dict(body, model="other"),
                expect=404,
            )
            assert req(base + "/v1/chat/completions", alice, body)["choices"]
            req(base + "/v1/chat/completions", body=body, expect=401)
            assert b"[DONE]" in req(
                base + "/v1/chat/completions",
                bob["key"],
                dict(body, stream=True, stream_options={"include_usage": True}),
            )
            if args.browser:
                req(base+'/v1/chat/completions', browser_key, dict(body,stream=True,stream_options={'include_usage':True}))
                with sync_playwright() as playwright:
                    browser=playwright.chromium.launch(channel='chrome',args=['--no-proxy-server'])
                    ctx=browser.new_context(storage_state=member_session,ignore_https_errors=True)
                    page=ctx.new_page();page.goto(base+'/docs')
                    page.get_by_role('button',name='我的调用').click()
                    expect(page.get_by_role('heading',name='推理性能')).to_be_visible()
                    for column in ['首段推理','首段正文']:
                        expect(page.get_by_role('columnheader',name=column)).to_be_visible()
                    payload=ctx.request.post(base+'/portal/usage',data=own,headers={'X-Phyxi-Portal':'1'}).json()
                    assert payload['totals']['ttft_samples']>=1 and len(payload['keys'])==1
                    assert all(r['key_name']=='OpenCode' for r in payload['recent'])
                    capture('performance')
                    page.set_viewport_size({'width':390,'height':844})
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
                    browser.close()
            # Change only the gateway. A fresh connection to the same HTTPS URL must
            # fail while the same payload still completes at the model's own listener.
            task("gateway_stop", "gateways", "entrance")
            try:
                req(base + "/v1/chat/completions", alice, body)
            except urllib.error.URLError as err:
                if not isinstance(err.reason, ConnectionRefusedError):
                    raise
            else:
                raise AssertionError("workspace completion succeeded with its gateway stopped")
            direct = f"http://127.0.0.1:{model_port}/v1/chat/completions"
            assert req(direct, body=body)["choices"]
            task("gateway_start", "gateways", "entrance")
            assert req(base + "/v1/chat/completions", alice, body)["choices"]
            print(
                f"PASS: HTTPS gateway :{gw_port} (trusted CA + personal key) -> 200; "
                f"gateway stopped -> connection refused; direct model :{model_port} -> 200; "
                "same gateway URL and key after restart -> 200"
            )
            if not args.llama:
                task("verify", "deployments", "a")
                assert req(base + "/docs", alice)["capabilities"]["text"] == "verified"
            if args.opencode:
                client = ac("/workspaces/dev/export")["opencode_v2"]
                directory = root / "client"
                directory.mkdir()
                config = directory / "opencode.json"
                config.write_text(json.dumps(client))
                xenv = {
                    **os.environ,
                    **{
                        "XDG_" + k + "_HOME": str(directory / k.lower())
                        for k in ("STATE", "CACHE", "CONFIG", "DATA")
                    },
                    "WORKSPACE_TEST_KEY": browser_key if args.browser else alice,
                    "OPENCODE_CONFIG": str(config),
                    "NODE_EXTRA_CA_CERTS": str(ca),
                    "SSL_CERT_FILE": str(ca),
                    "OPENCODE_DISABLE_MODELS_FETCH": "1",
                    "NO_PROXY": "localhost,127.0.0.1",
                    "no_proxy": "localhost,127.0.0.1",
                }
                # Keep the client prompt inside the bounded CPU test backend's context.
                client["agents"] = {
                    "probe": {
                        "mode": "primary",
                        "steps": 3,
                        "system": "You answer general knowledge questions in English. Use a full sentence.",
                        "permissions": [
                            {"action": "*", "resource": "*", "effect": "deny"}
                        ],
                    }
                }
                config.write_text(json.dumps(client))
                run = subprocess.run(
                    [
                        str(args.opencode.resolve()),
                        "run",
                        "--standalone",
                        "--agent",
                        "probe",
                        "--model",
                        "phyxi/workspace-model",
                        "--format",
                        "json",
                        "What is the capital of France?" if args.llama else "Say pong.",
                    ],
                    cwd=directory,
                    env=xenv,
                    capture_output=True,
                    text=True,
                    timeout=90,
                )
                output = run.stdout + run.stderr
                messages = [
                    json.loads(line)
                    for line in run.stdout.splitlines()
                    if line.startswith("{")
                ]
                has_text = any(
                    m.get("type") == "text" and m.get("part", {}).get("text")
                    for m in messages
                )
                assert (
                    run.returncode == 0
                    and has_text
                    and (args.llama or "workspace pong" in output)
                ), (run.returncode, output.replace(alice, "[key]")[-2500:])
                print(
                    "PASS: installed OpenCode sent a completion over trusted workspace TLS"
                )
            bob_second = ac(
                "/workspaces/dev/members",
                {"member": bob_id, "label": "CI", "expires": int(time.time()) + 300},
            )
            ac("/workspaces/dev/keys/" + bob["id"], method="DELETE")
            req(base + "/v1/models", bob_second["key"])
            ac("/workspaces/dev/members/" + bob_id, method="DELETE")
            req(base + "/v1/models", bob_second["key"], expect=401)
            ac(
                "/workspaces/dev/members",
                {"member": bob_id, "label": "blocked"},
                expect=400,
            )
            ac("/workspaces/dev/members/" + bob_id, method="PUT")
            req(base + "/v1/models", bob_second["key"], expect=401)
            req(
                base + "/v1/models",
                ac("/workspaces/dev/members", {"member": bob_id, "label": "new"})["key"],
            )
            req(base + "/v1/models", bob["key"], expect=401)
            req(base + "/v1/models", alice)
            put("workspaces", "dev", {**w, "deployment": "b"}, 1)
            info = ac("/workspaces/dev/release")
            assert (
                info["changed"]
                and info["published"]["instance"] == "a"
                and info["draft"]["deployment"] == "b"
            )
            req(base + "/v1/chat/completions", alice, body)
            if args.llama:
                for _ in range(20):
                    rows=ac('/deployments/a/performance')['samples']
                    if any((r.get('decode_active_tps') or 0)>0 for r in rows):
                        break
                    time.sleep(0.5)
                else:
                    raise AssertionError(('expected actual llama.cpp decode throughput',rows[-2:]))
            task("stop", "deployments", "a")
            if args.llama:
                offline=ac('/deployments/a/performance?minutes=1440')
                assert offline['error'] and offline['samples'][-1]['owner']==rows[-1]['owner']
            task("start", "deployments", "b")
            req(base + "/v1/chat/completions", alice, body, expect=503)
            assert req(base + "/v1/chat/completions", second_scope, body)["choices"]
            ac(
                "/workspaces/dev/release",
                {"revision": 1, "fingerprint": "stale"},
                expect=409,
            )
            ac(
                "/workspaces/dev/release",
                {"revision": 1, "fingerprint": info["draft_token"]},
            )
            assert (
                ac(
                    "/workspaces/dev/release",
                    {"revision": 1, "fingerprint": info["draft_token"]},
                )["revision"]
                == 2
            )
            req(base + "/v1/chat/completions", alice, body)
            usage = ac("/usage")
            assert {r["member"] for r in usage["members"]} >= {None, alice_id, bob_id}
            assert any(
                r["revision"] == 2 and r["deployment"] == "b" and r["status"] == 200
                for r in usage["requests"]
            )
            if not args.llama:
                assert any(
                    r["input_tokens"] == 11
                    and r["output_tokens"] == 3
                    and r["cached_tokens"] == 5
                    and r["ttft_us"] >= 40_000
                    and r["reasoning_us"] == r["ttft_us"]
                    and r["content_us"] - r["reasoning_us"] >= 25_000
                    and r["finish_reason"] == "length"
                    and r["decode_us"] >= 30_000
                    and 0 < r["generation_tps"] < 70
                    and r["member"] == bob_id
                    for r in usage["requests"]
                )
            assert alice not in json.dumps(usage) and json.dumps(
                body["messages"]
            ) not in json.dumps(usage)
            measured = ac("/usage?group_by=model")["analytics"]
            assert measured["totals"]["complete"] > 0
            if not args.llama:
                assert measured["totals"]["ttft_samples"] >= measured["totals"]["tps_samples"] > 0
            assert sum((b["input_tokens"] or 0) for b in measured["buckets"]) == measured["totals"]["input_tokens"]
            task("stop", "deployments", "b")
            task("gateway_stop", "gateways", "entrance")
            # Simulate an upgrade with an existing shared-key workspace.
            put("gateways", "old-gw", {"deployment": "a", "config": gc})
            proc.terminate()
            proc.wait(timeout=10)
            with sqlite3.connect(state / "state.db") as db:
                catalog = json.loads(db.execute("SELECT value FROM settings WHERE key='catalog-v1'").fetchone()[0])
                catalog["records"]["workspaces"]["old"] = {
                    "name": "old", "revision": 1,
                    "data": {"gateway": "old-gw", "credential_env": "OLD_WORKSPACE_KEY"},
                }
                db.execute("UPDATE settings SET value=? WHERE key='catalog-v1'", (json.dumps(catalog),))
            proc = subprocess.Popen(
                [ROOT / "target/debug/phyxi-console"], env=env, stdout=log, stderr=log
            )
            for _ in range(100):
                try:
                    catalog = ac("/catalog")
                    break
                except OSError:
                    time.sleep(0.1)
            assert catalog["records"]["workspaces"]["old"]["data"]["deployment"] == "a"
            assert ac("/workspaces/old/release")["published"]["instance"] == "a"
            assert ac("/workspaces/dev/release")["revision"] == 2
            task("gateway_start", "gateways", "entrance")
            req(base + "/v1/models", alice)
            req(base + "/v1/models", bob["key"], expect=401)
            assert ac("/usage?member=alice")["members"][0]["requests"] >= 3
            task("gateway_stop", "gateways", "entrance")
            print(
                "PASS: TLS docs and model list offline, scoped personal keys, streaming, usage, revocation, same-model/port instance switch, frozen release"
            )
        finally:
            if proc.poll() is None:
                try:
                    status = ac("/status")
                    if status.get("job"):
                        jobs = ac("/jobs")
                        owner = next(j for j in jobs if j["id"] == status["job"])
                        task("stop", "deployments", owner["composition"]["id"])
                    if ac("/gateways/entrance/readiness")["running"]:
                        task("gateway_stop", "gateways", "entrance")
                except Exception as exc:
                    print("Cleanup:", repr(exc))
            proc.terminate()
            proc.wait(timeout=10)
            log.close()


if __name__ == "__main__":
    main()
