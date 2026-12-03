const assert = require('node:assert/strict');
const {fork} = require('node:child_process');
const {once} = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

test('Homebridge settings serve only this plugin’s source IDs and typed network addresses', {timeout: 10000}, async t => {
  const root = path.join(__dirname, '..');
  const storage = await fs.mkdtemp(path.join(os.tmpdir(), 'hb-device-info-'));
  t.after(() => fs.rm(storage, {recursive: true, force: true}));
  const secret = 'private-value-never-returned';
  const username = '02:00:00:00:00:21';
  const {alias, packages} = require(path.join(root, 'homebridge-ui/devices.js'));
  const accessory = (displayName, device) => ({plugin: packages[0], platform: alias, displayName, context: {device}});
  const write = (file, value) => fs.writeFile(file, JSON.stringify(value));
  const block = {connectorKey: secret, hubIps: ['192.0.2.5']};
  const cached = [
    accessory('Shade', {mac: 'AABBCCDDEEFF0002', deviceType: '10000000', hubIp: '192.0.2.3', hubToken: secret}),
    accessory('Curtain', {mac: 'AABBCCDDEE01', deviceType: '22000000', hubIp: '192.0.2.4', hubToken: secret}),
    accessory('No address', {mac: 'motor-3', deviceType: '10000000', hubIp: 'not-an-ip', hubToken: secret}),
  ];
  const expected = [
    ['Shade', 'AABBCCDDEEFF0002', 'Hub', '192.0.2.3', 'AA:BB:CC:DD:EE:FF'],
    ['Curtain', 'AABBCCDDEE01', 'Device', '192.0.2.4', 'AA:BB:CC:DD:EE:01'],
    ['No address', 'motor-3', 'Hub', '', ''],
    ['Configured Connector host', '', '', '192.0.2.5', ''],
  ];
  const config = {platform: alias, _bridge: {username}, ...block};
  await write(path.join(storage, 'config.json'), {platforms: [config]});
  await fs.mkdir(path.join(storage, 'accessories'));
  await write(path.join(storage, 'accessories', 'cachedAccessories.020000000021'), [
    ...cached, {plugin: 'unrelated', platform: alias, displayName: secret, context: {device: {id: secret, mac: secret}}},
  ]);
  await write(path.join(storage, 'accessories', 'cachedAccessories'), [accessory(secret, {id: secret, mac: secret})]);
  const child = fork(path.join(root, 'homebridge-ui/server.js'), [], {
    env: {...process.env, HOMEBRIDGE_STORAGE_PATH: storage, HOMEBRIDGE_CONFIG_PATH: path.join(storage, 'config.json')},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  t.after(() => child.kill());
  const [ready] = await once(child, 'message');
  assert.equal(ready.action, 'ready');
  const response = once(child, 'message');
  child.send({action: 'request', path: '/device-identifiers', requestId: 1, body: {path: '/unrelated'}});
  const [result] = await response;
  assert.equal(result.payload.success, true);
  assert.ok(!JSON.stringify(result.payload.data).includes(secret));
  assert.deepEqual(result.payload.data, expected);
});
