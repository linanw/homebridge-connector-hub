import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccessoryMetadata, retireMetadata } from '../lib/matterdesk/metadata.mjs';

function fixture(t, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'hb-plugin-metadata-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const options = { directory, namespace: 'test', identity: 'device-42', name: 'Desk',
    rooms: [{key:'study',label:'Study'}, {key:'lobby',label:'Lobby'}], ...overrides };
  const record = new AccessoryMetadata(options);
  const bind = { identity: options.identity, home: randomUUID(), accessory: randomUUID(),
    rooms: Object.fromEntries(options.rooms.map(r => [r.key, randomUUID()])) };
  const write = (file, value) => writeFileSync(join(record.exchange, file + '.json'), JSON.stringify(value));
  const read = file => JSON.parse(readFileSync(join(record.exchange, file + '.json'), 'utf8'));
  const request = patch => ({ identity: options.identity, expectedVersion: record.projection().state.version, requestKey: randomUUID(), ...patch });
  return { options, record, write, read, bind, request };
}

test('a local rename survives missing Apple authorization, restart, lost replies and version conflicts', t => {
  const { options, record, request } = fixture(t);
  const other = new AccessoryMetadata({...options, identity:'unrelated'});
  const original = other.projection();
  const rename = request({name:'书桌'}), stale = request({name:'Other'});
  assert.throws(() => record.accept('', rename));
  assert.throws(() => record.accept('a', {...rename, identity:'unrelated'}));
  assert.throws(() => record.accept('a', {...rename, name:'书'.repeat(54)}));
  assert.throws(() => record.accept('a', {...rename, roomKey:'study'}));
  record.accept('a', rename);
  const restart = new AccessoryMetadata(options);
  restart.reconcile();
  assert.equal(restart.projection().state.name, '书桌');
  assert.equal(restart.projection().state.sourceStatus, 2);
  assert.equal(restart.projection().state.appleStatus, 4);
  restart.accept('a', rename);
  assert.throws(() => restart.accept('a', {...rename, name:'Changed'}));
  assert.throws(() => restart.accept('b', rename));
  assert.throws(() => restart.accept('b', stale));
  assert.deepEqual(other.projection(), original);
  assert.equal(new AccessoryMetadata(options).projection().state.name, '书桌');
  rmSync(record.file);
  assert.notEqual(new AccessoryMetadata(options).projection().state.version, rename.expectedVersion);
});

for (const [title, patch] of Object.entries({
  rename:{name:'Evening'}, move:{roomKey:'study'}, combined:{name:'Evening',roomKey:'study'}
})) {
  test(title + ' uses the confirmed binding, persists local fields and waits for actual Apple readback', t => {
    const { record, options, request, write, read, bind } = fixture(t);
    const stale = request(patch);
    write('binding', bind);
    assert.throws(() => record.accept('fabric', stale), /Stale/);
    const edit = request(patch);
    record.accept('fabric', edit);
    assert.throws(() => record.accept('b', request({name:'Overlapping'})), /pending/);
    record.reconcile();
    const job = read('request');
    assert.equal(job.name, patch.name);
    assert.equal(job.room, bind.rooms[patch.roomKey]);
    assert.equal(record.projection().state.appleStatus, 1);
    const receipt = {...job, name:patch.name || options.name, room:job.room || ''};
    write('receipt', {...receipt, accessory:randomUUID()});
    record.reconcile();
    assert.equal(record.projection().state.appleStatus, 1);
    write('receipt', receipt);
    const restored = new AccessoryMetadata(options);
    restored.reconcile();
    const {state} = restored.projection();
    assert.equal(state.name, patch.name || options.name);
    assert.equal(state.roomKey, patch.roomKey || '');
    assert.equal(state.lastRequest, edit.requestKey);
    assert.equal(state.sourceStatus, 2);
    assert.equal(state.appleStatus, 2);
    assert.deepEqual(read('request'), {});
    assert.equal(read('inventory').name, state.name);
  });
}

test('Apple partial, rebind and delivery timeout preserve independently verified source edits', t => {
  const { record, options, request, write, read, bind } = fixture(t);
  write('binding', bind);
  record.reconcile();
  record.accept('a', request({name:'Read',roomKey:'study'}));
  record.reconcile();
  write('receipt', {...read('request'), room:bind.rooms.lobby});
  record.reconcile();
  assert.equal(record.projection().state.appleStatus, 5);
  record.accept('a', request({roomKey:'lobby'}));
  write('binding', {...bind, accessory:randomUUID()});
  record.reconcile();
  assert.equal(record.projection().state.appleStatus, 4);
  record.accept('a', request({name:'Timeout'}));
  record.data.work.expires = Date.now() - 1;
  record.reconcile();
  assert.deepEqual([record.projection().state.appleStatus, record.projection().state.sourceStatus], [4, 2]);
  assert.equal(new AccessoryMetadata({...options,name:'Changed in config'}).projection().state.name, 'Changed in config');
});

test('rooms use stable keys, disambiguate equal labels, and expose the reported room before binding', t => {
  const rooms = [{key:'a',label:'Office'}, {key:'b',label:'Office'}, {key:'c',label:'Other'}];
  const { record, options, write, bind, request } = fixture(t, { rooms, roomKey:'a' });
  assert.equal(record.projection().rooms[0].key, 'a');
  assert.equal(record.projection().state.writeMask, 1);
  write('binding', {...bind, rooms:{b:bind.rooms.b}});
  record.reconcile();
  assert.deepEqual(record.projection().rooms.map(r => r.key), ['a', 'b']);
  assert.equal(new Set(record.projection().rooms.map(r => r.label)).size, 2);
  assert.throws(() => record.accept('fabric', request({roomKey:'c'})));
  assert.equal(new AccessoryMetadata({...options, identity:'d2', roomKey:''}).projection().rooms.length, 0);
});

test('removing a device retires Apple inventory and jobs and invalidates the old edit baseline', t => {
  const {record, options, write, read, bind, request} = fixture(t);
  write('binding', bind);
  record.reconcile();
  record.accept('a', request({roomKey:'study'}));
  record.reconcile();
  const stale = request({name:'From old binding'});
  assert.ok(read('request').id);
  retireMetadata(options.directory, options.namespace, options.identity);
  for (const file of ['inventory', 'binding', 'request']) assert.throws(() => read(file), { code:'ENOENT' });
  const restored = new AccessoryMetadata(options);
  assert.equal(restored.projection().state.appleStatus, 4);
  assert.equal(restored.projection().state.writeMask, 1);
  assert.throws(() => restored.accept('a', stale), /Stale/);
});
