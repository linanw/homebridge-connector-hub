"""Exercise the actual installed tarball through a Homebridge upgrade and restart.

Run on Linux with the repo's dev dependencies installed:
python3 test/tarball-smoke.py PATH_TO_TARBALL [OLD_PACKAGE_OR_TARBALL]
"""
import json
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time

REPO = Path(__file__).resolve().parents[1]
HOMEBRIDGE = REPO / 'node_modules/homebridge/bin/homebridge.js'
HUB = '127.0.0.2'
KEY = 'fixturekey123456'
MAC = '001122334455'
MOTOR = MAC + '0001'
BINARY = MAC + '0002'
TDBU = MAC + '0003'
PLUGIN = '@linanw/homebridge-connector-hub'
POSITION = [30]


def simulate(hub):
    while True:
        try:
            packet, peer = hub.recvfrom(65535)
        except OSError:
            return
        command = json.loads(packet)
        kind = command['msgType']
        reply = {'msgType': kind + 'Ack', 'msgID': command['msgID']}
        if kind == 'GetDeviceList':
            reply.update(mac=MAC, deviceType='02000001', token=KEY,
                         data=[{'mac': motor, 'deviceType': '10000000'} for motor in [MOTOR, BINARY, TDBU]])
        else:
            reply.update(mac=command['mac'], deviceType='10000000', data={
                'type': 1, 'operation': 2, 'currentPosition': POSITION[0], 'targetPosition': POSITION[0],
                'wirelessMode': 1, 'batteryLevel': 1500, 'voltageMode': 1, 'currentState': 3,
                'currentAngle': 0, 'chargingState': 0,
            })
            if command['mac'] == BINARY:
                reply['data'].pop('currentPosition')
                reply['data'].update(wirelessMode=0, operation=1)
            if command['mac'] == TDBU:
                reply['data'].update(type=9, currentPosition_T=60, currentPosition_B=20)
        hub.sendto(json.dumps(reply).encode(), peer)


def free_port(kind):
    with socket.socket(socket.AF_INET, kind) as sock:
        sock.bind(('127.0.0.1', 0))
        return sock.getsockname()[1]


def smoke(stage, tarball, baseline):
    home = stage / 'home'
    plugins = stage / 'plugins'
    home.mkdir()
    plugins.mkdir()
    config_path = home / 'config.json'
    config_path.write_text(json.dumps({
        'bridge': {'name': 'Connector Test', 'username': '0E:11:22:31:4A:9A', 'bind': ['lo'],
                   'port': free_port(socket.SOCK_STREAM), 'pin': '111-22-333',
                   'matter': {'enabled': True, 'port': free_port(socket.SOCK_DGRAM)}},
        'platforms': [{'platform': 'ConnectorHub', 'name': 'Test blinds', 'connectorKey': KEY,
                       'hubIps': [HUB], 'refreshIntervalMs': 500}],
    }))

    def npm(*args):
        subprocess.run(['npm', '--prefix', str(plugins), *args, '--ignore-scripts', '--no-audit',
                        '--no-fund'], check=True, stdout=subprocess.DEVNULL)

    def boot(name, ready):
        log = stage / (name + '.log')
        with log.open('w') as stream:
            child = subprocess.Popen(['node', str(HOMEBRIDGE), '-U', str(home), '-P', str(plugins / 'node_modules'),
                                      '--strict-plugin-resolution', '-D'], stdout=stream, stderr=subprocess.STDOUT)
            try:
                deadline = time.monotonic() + 45
                while time.monotonic() < deadline and child.poll() is None:
                    if ready(log.read_text()):
                        time.sleep(1)  # let the state and cache write complete
                        break
                    time.sleep(.2)
                else:
                    errors = [line for line in log.read_text().splitlines() if 'failed' in line.lower()]
                    raise RuntimeError(f'{name} did not become ready. ' + '\n'.join(errors[-5:]))
            finally:
                if child.poll() is None:
                    child.send_signal(signal.SIGTERM)
                    try:
                        child.wait(10)
                    except subprocess.TimeoutExpired:
                        child.kill()
                        child.wait()
        return log.read_text()

    def hap():
        rows = json.loads((home / 'accessories/cachedAccessories').read_text())
        assert len(rows) == 4, 'expected two single motors and two TDBU rails'
        return {row['UUID']: row['plugin'] for row in rows}

    def matter(uuids):
        directory = home / 'matter'
        rows = json.loads(next(directory.rglob('accessories.json')).read_text())
        assert {row['uuid'] for row in rows} == set(uuids)
        assert {row['serialNumber'] for row in rows} == {MOTOR, BINARY, TDBU + '-T', TDBU + '-B'}
        numbers = {}
        for row in rows:
            uid = row['uuid']
            assert row['plugin'] == PLUGIN
            assert row['clusters']['matterDeskPluginMetadata']['state']['identity'] == uid
            covering = row['clusters']['windowCovering']
            if row['serialNumber'] == MOTOR:
                assert covering['currentPositionLiftPercent100ths'] == 100 * POSITION[0]
            if row['serialNumber'] == BINARY:
                assert 'currentPositionLiftPercent100ths' not in covering
            numbers[uid] = next(directory.rglob('*.' + uid + '.__number__')).read_text()
        assert len(set(numbers.values())) == len(uuids)
        return numbers

    def ready(log):
        return sum('✓matterDeskPluginMetadata' in line for line in log.splitlines()) >= 4

    npm('install', baseline)
    boot('upstream', lambda log: sum('Updating position:' in line for line in log.splitlines()) >= 4)
    original = hap()
    assert set(original.values()) == {'homebridge-connector-hub'}
    npm('uninstall', 'homebridge-connector-hub')
    npm('install', str(tarball))
    upgrade = boot('upgrade', ready)
    scoped = {uid: PLUGIN for uid in original}
    assert 'being transformed!' in upgrade and hap() == scoped
    assert 'Updating position:' not in upgrade
    numbers = matter(original)

    config = json.loads(config_path.read_text())
    config['platforms'][0]['enableDebugLog'] = True
    config_path.write_text(json.dumps(config))
    POSITION[0] = 65
    restart = boot('restart', ready)
    assert 'Loading accessory from cache:' in restart
    position_logs = [line for line in restart.splitlines() if 'Updating position:' in line]
    assert len(position_logs) >= 4 and all('[DEBUG]' in line for line in position_logs)
    assert hap() == scoped and matter(original) == numbers, 'endpoint number changed across restart'
    for failure in ['Matter blind update failed', 'MatterDesk metadata update failed', 'Failed to register Matter accessory']:
        assert failure not in upgrade + restart, failure
    print('Homebridge loaded the tarball, migrated the cached HAP owner, restored the Matter endpoint number, '
          'and refreshed the motor position after restart.')


if __name__ == '__main__':
    tarball = Path(sys.argv[1]).resolve(strict=True)
    baseline = sys.argv[2] if len(sys.argv) > 2 else 'homebridge-connector-hub@1.1.9'
    if Path(baseline).is_file():
        baseline = str(Path(baseline).resolve())
    with tempfile.TemporaryDirectory(prefix='connector-upgrade-') as directory, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as hub:
        hub.bind((HUB, 32100))
        threading.Thread(target=simulate, args=(hub,), daemon=True).start()
        smoke(Path(directory), tarball, baseline)
