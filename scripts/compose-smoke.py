"""Integration test on the public repo's disposable, standard Linux runner only."""
import json
import os
import re
import subprocess
import uuid
from urllib.request import Request, urlopen


def run(*args):
    return subprocess.check_output(list(args), text=True).strip()


def check(ok, reason):
    if not ok:
        raise RuntimeError(reason)


origin = 'http://127.0.0.1:4318'


def request(path, body=None, status=200, raw=False):
    data = json.dumps(body).encode() if body is not None else None
    headers = {'Content-Type': 'application/json', 'Origin': origin} if data else {}
    with urlopen(Request(origin + path, data=data, headers=headers), timeout=8) as r:
        check(r.status == status and r.geturl() == origin + path, 'unexpected response')
        return r.read().decode() if raw else json.load(r)


def main():
    check(os.getenv('GITHUB_ACTIONS') == 'true' and os.getenv('GITHUB_REPOSITORY') == 'hamkichi/yoriai',
          'disposable CI runner required')
    check(not os.getenv('DOCKER_HOST') and not os.getenv('COMPOSE_FILE'), 'unexpected override')
    context = run('docker', 'context', 'inspect', run('docker', 'context', 'show'))
    check(json.loads(context)[0]['Endpoints']['docker']['Host'].startswith('unix://'), 'local daemon required')
    version = run('docker', 'version', '--format', '{{.Server.Version}}')
    check(int(version.split('.', 1)[0]) >= 28, 'Docker Engine 28+ required')
    print('Engine:', version, 'Compose:', run('docker', 'compose', 'version', '--short'), flush=True)
    project = 'yoriai-smoke-' + uuid.uuid4().hex
    volume = project + '_hub-data'
    compose = ['docker', 'compose', '-f', 'compose.yaml', '-p', project]
    check(not run(*compose, 'ps', '-a', '-q') and volume not in run('docker', 'volume', 'ls', '-q').splitlines(),
          'test project already exists')

    try:
        subprocess.run(compose + ['up', '--build', '--wait', '--wait-timeout', '90'], check=True)
        container = run(*compose, 'ps', '-q', 'hub')
        inspect = json.loads(run('docker', 'inspect', container))[0]
        host = inspect['HostConfig']
        check(inspect['State']['Health']['Status'] == 'healthy', 'not healthy')
        check(inspect['NetworkSettings']['Ports'] == {'4318/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '4318'}]},
              'unexpected port exposure')
        check(host['ReadonlyRootfs'] and host['CapDrop'] == ['ALL'] and not host['Privileged'] and
              any(o in ('no-new-privileges:true', 'no-new-privileges=true', 'no-new-privileges')
                  for o in host['SecurityOpt']), 'unexpected privileges')
        check(run(*compose, 'exec', '-T', 'hub', 'id', '-u') != '0', 'root runtime')
        mounts = inspect['Mounts']
        check(len(mounts) == 1 and mounts[0]['Type'] == 'volume' and mounts[0]['Name'] == volume and
              mounts[0]['Destination'] == '/app/data/hub' and mounts[0]['RW'], 'unexpected data mount')
        check(request('/healthz') == {'ok': True, 'mode': 'mock-local'}, 'not Mock')
        html = request('/', raw=True)
        script = re.search(r'src="(/assets/[\w.-]+\.js)"', html)
        check('<div id="root">' in html and script and len(request(script[1], raw=True)) > 0, 'UI bundle missing')
        room = request('/api/rooms', {'name': '合成テスト', 'requestId': 'compose-test-room'}, 201)['room']
        path = '/api/rooms/' + room['id'] + '/messages'
        target = room['id'] + ':reviewer'
        messages = request(path, {'requestId': 'compose-test-send', 'text': '合成の依頼', 'targets': [target]}, 201)['messages']
        check(len(messages) == 2 and messages[1]['kind'] == 'mock' and messages[1]['senderId'] == target and
              messages[1]['replyTo'] == messages[0]['id'], 'missing targeted Mock reply')
        roster = '/api/rooms/' + room['id'] + '/mock-participants'
        guest = next(c['id'] for c in request(roster)['candidates'] if c['name'] == 'Grok (Mock)')
        check(not request(roster, {'candidateId': guest}, 201)['duplicate'], 'first join missing')
        check(request(roster, {'candidateId': guest})['duplicate'], 'duplicate join changed state')
        reply = request(path, {'requestId':'compose-guest-send','text':'試験','targets':[guest]}, 201)['messages']
        check(len(reply) == 2 and reply[1]['senderId'] == guest and reply[1]['kind'] == 'mock' and
              reply[1]['replyTo'] == reply[0]['id'], 'selected guest Mock did not respond')
        messages += reply
        left = request(roster, {'candidateId': guest, 'joined': False, 'revision': 1}, 201)
        check(left['revision'] == 2 and guest not in [m['id'] for m in left['members']], 'guest still joined')
        subprocess.run(compose + ['down'], check=True)
        subprocess.run(compose + ['up', '--wait', '--wait-timeout', '90'], check=True)
        check(request('/healthz') == {'ok': True, 'mode': 'mock-local'} and
              request('/api/rooms')['rooms'] == [room] and request(path)['messages'] == messages,
              'room/history not restored')
        saved = next(c for c in request(roster)['candidates'] if c['id'] == guest)
        check(not saved['joined'] and saved['revision'] == 2, 'departure not restored')
        back = request(roster, {'candidateId': guest, 'joined': True, 'revision': 2}, 201)
        check(sum(m['id'] == guest for m in back['members']) == 1 and back['revision'] == 3, 'Mock did not rejoin')
        check(len(request(path, {'requestId':'compose-rejoined','text':'再試験','targets':[guest],
                                'targetRevisions':{guest:3}}, 201)['messages']) == 2, 'no reply after rejoining')
        print('PASS: departure persisted through down/up, history intact, explicit rejoin and reply', flush=True)
        print('PASS: room-scoped guest Mock join, duplicate, reply and persistence', flush=True)
        print('PASS: loopback, non-root, health, UI bundle, Mock reply, down/up and history', flush=True)
    finally:
        # Project/volume were absent before this run and have a fresh random name.
        subprocess.run(compose + ['down', '--volumes'], check=True)
        check(not run(*compose, 'ps', '-a', '-q') and volume not in run('docker', 'volume', 'ls', '-q').splitlines(),
              'test cleanup incomplete')


if __name__ == '__main__':
    main()
