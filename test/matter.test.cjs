const assert = require('node:assert/strict');
const {mkdtemp, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {join, dirname} = require('node:path');
const {pathToFileURL} = require('node:url');
const test = require('node:test');
const {ConnectorAccessory} = require('../dist/connectorAccessory');
const {ConnectorHubClient} = require('../dist/connectorhub/connectorHubClient');
const {coveringEndpoint} = require('../dist/matter');
const {Log} = require('../dist/util/log');

test('Matter covering commands reach the correct motor and state follows the hub', async t => {
  const storage = await mkdtemp(join(tmpdir(), 'connector-matter-'));
  process.env.MATTER_STORAGE_PATH = storage;
  await import('@matter/nodejs');
  const {Endpoint, ServerNode} = await import('@matter/main');
  const {HomebridgeAPI} = await import(pathToFileURL(join(dirname(require.resolve('homebridge')), 'api.js')));
  const api = new HomebridgeAPI();
  await api.loadMatterAPI();
  const server = await ServerNode.create({id:'test-hub', network:{port:0}});
  t.after(async () => { await server.close(); await rm(storage, {recursive:true, force:true}); });
  const writes = [];
  let working = true;
  t.mock.method(ConnectorHubClient.prototype, 'getDeviceState', async () => undefined);
  t.mock.method(ConnectorHubClient.prototype, 'setDeviceState', async data => {
    writes.push(data);
    return working ? {data:{}} : undefined;
  });
  Log.configure({info() {}, warn() {}, error() {}}, false);
  async function motor(id, device, data, reverseDirection = []) {
    const platform = {api, Service:api.hap.Service, Characteristic:api.hap.Characteristic,
      config:{connectorKey:'fixturekey123456', reverseDirection}};
    const mac = '0011223344550001';
    const info = {mac, deviceType:'10000000', subType:1, tdbuType:'', hubIp:'127.0.0.1', hubToken:'fixturekey123456', ...device};
    const accessory = new api.platformAccessory('Fixture ' + id, api.hap.uuid.generate(mac + id));
    accessory.context.device = info;
    const handler = new ConnectorAccessory(platform, accessory, {mac, deviceType:info.deviceType,
      data:{wirelessMode:1, currentPosition:40, ...data}});
    t.after(() => handler.stop());
    const spec = coveringEndpoint(api.matter, handler);
    const endpoint = await server.add(new Endpoint(spec.deviceType, {id, windowCovering:spec.clusters.windowCovering}));
    const behavior = spec.deviceType.behaviors.windowCovering;
    const command = (name, args) => endpoint.act(agent => agent.get(behavior)[name](args));
    return {spec, endpoint, handler, command, behavior};
  }
  const blind = await motor('blind', {}, {batteryLevel:1500, voltageMode:1});
  assert.equal(blind.spec.clusters.powerSource.batPercentRemaining, 100);
  assert.equal(blind.endpoint.stateOf(blind.behavior).currentPositionLiftPercent100ths, 4000);
  await blind.command('goToLiftPercentage', {liftPercent100thsValue:7025});
  assert.deepEqual(writes.pop(), {targetPosition:70});
  assert.equal(blind.endpoint.stateOf(blind.behavior).currentPositionLiftPercent100ths, 4000);
  assert.equal(blind.handler.matterState().positions.targetPositionLiftPercent100ths, 7000);
  await blind.command('upOrOpen');
  await blind.command('downOrClose');
  await blind.command('stopMotion');
  assert.deepEqual(writes.splice(0), [{targetPosition:0}, {targetPosition:100}, {operation:2}]);
  working = false;
  await assert.rejects(blind.command('downOrClose'));
  writes.length = 0;
  working = true;
  const binary = await motor('binary', {}, {wirelessMode:0, currentPosition:undefined, operation:1});
  assert.equal(binary.behavior.features.positionAwareLift, false);
  assert.equal('currentPositionLiftPercent100ths' in binary.spec.clusters.windowCovering, false);
  await binary.command('downOrClose');
  await binary.command('upOrOpen');
  assert.deepEqual(writes.splice(0), [{operation:0}, {operation:1}]);

  const top = await motor('top', {tdbuType:' Top-Down', subType:9}, {currentPosition_T:65});
  const bottom = await motor('bottom', {tdbuType:' Bottom-Up', subType:9}, {currentPosition_B:10});
  assert.notEqual(top.spec.serialNumber, bottom.spec.serialNumber);
  assert.equal(top.spec.clusters.windowCovering.currentPositionLiftPercent100ths, 3500);
  await top.command('goToLiftPercentage', {liftPercent100thsValue:7000});
  await bottom.command('goToLiftPercentage', {liftPercent100thsValue:7000});
  await top.command('stopMotion');
  assert.deepEqual(writes.splice(0), [{targetPosition_T:30}, {targetPosition_B:70}, {operation_T:2}]);

  const curtain = await motor('curtain', {deviceType:'22000000', subType:12}, {}, ['0011223344550001']);
  assert.equal(curtain.spec.clusters.windowCovering.type, 4);
  assert.equal(curtain.spec.clusters.windowCovering.currentPositionLiftPercent100ths, 4000);
  assert.equal(curtain.spec.clusters.powerSource, undefined);
  await curtain.command('upOrOpen');
  assert.deepEqual(writes.splice(0), [{targetPosition:0}]);
});
