const assert = require('assert').strict;
const { queueForHub } = require('../dist/connectorhub/hubQueue');
const { ConnectorAccessory } = require('../dist/connectorAccessory');
const { ConnectorHubPlatform } = require('../dist/platform');
const { kNetworkSettings } = require('../dist/connectorhub/connector-hub-constants');
const { Log } = require('../dist/util/log');

async function checkQueue() {
  const queue = queueForHub('hub-a');
  const seen = [];
  let release;
  const running = queue.enqueue(() => new Promise(resolve => { release = resolve; }), false);
  const read = queue.enqueue(async () => seen.push('read'), false);
  const write1 = queue.enqueue(async () => seen.push('write1'), true);
  const write2 = queue.enqueue(async () => seen.push('write2'), true);
  await queueForHub('hub-b').enqueue(async () => seen.push('other'), false);
  release();
  await Promise.all([running, read, write1, write2]);
  assert.deepEqual(seen, ['other', 'write1', 'write2', 'read']);
}

async function checkState() {
  const ack = { msgType: 'ReadDeviceAck', data: { currentPosition: 30 } };
  let reply;
  const a = Object.assign(Object.create(ConnectorAccessory.prototype), {
    platform: { api: { hap: { HapStatusError: Error } } },
    accessory: { displayName: 'test' }, client: { getDeviceState: async () => reply },
    currentState: ack, lastGoodAt: Date.now(), currentTargetPos: 30,
    toHomekitPercent: x => x, sanitizeDeviceState: x => x, updateWindowCoveringService() {},
  });
  await a.updateDeviceStatus();
  assert.equal(await a.getCurrentPosition(), 30);
  a.lastGoodAt -= kNetworkSettings.refreshIntervalMs * 4;
  await assert.rejects(a.getCurrentPosition(), /-70402/);
  await assert.rejects(a.getTargetPosition(), /-70402/);
  reply = ack;
  await a.updateDeviceStatus();
  assert.equal(await a.getCurrentPosition(), 30);
}

function checkDiscovery() {
  const mac = '001122334455';
  const accessory = { UUID: 'blind', context: { device: { mac: mac + '0001' } } };
  const changed = [], removed = [];
  const platform = Object.assign(Object.create(ConnectorHubPlatform.prototype), {
    cachedAccessories: [], missing: new Set(),
    accessoryHandlers: [{ accessory, updateEndpoint: (...args) => changed.push(args) }],
    unregisterDevice: a => removed.push(a.UUID),
  });
  platform.reconcileHub(mac, 'new-address', 'new-token', [accessory.context.device.mac]);
  assert.deepEqual(changed, [['new-address', 'new-token']]);
  platform.reconcileHub(mac, 'new-address', 'new-token', []);
  platform.reconcileHub('aabbccddeeff', 'other-address', 'other-token', []);
  assert.deepEqual(removed, []);
  platform.reconcileHub(mac, 'new-address', 'new-token', []);
  assert.deepEqual(removed, ['blind']);
}

(async () => {
  Log.configure(console, false);
  await checkQueue();
  await checkState();
  checkDiscovery();
  console.log('Queue, cached state recovery and hub reconciliation passed.');
})().catch(err => { console.error(err); process.exitCode = 1; });
