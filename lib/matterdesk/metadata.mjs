import { randomUUID } from 'node:crypto';
import { chownSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const component = /^[A-Za-z0-9_-]{1,96}$/;
const uuid = value => typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
const sameId = (a, b) => uuid(a) && uuid(b) && a.toLowerCase() === b.toLowerCase();
const validText = (value, limit) => typeof value === 'string' && !!value.trim() &&
  !/[\p{Cc}\p{Cs}]/u.test(value) && Buffer.byteLength(value) <= limit;

function read(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// Preserve access for the NAS account that owns the mounted exchange.
function inheritOwner(path) {
  if (process.getuid?.() === 0) {
    const owner = statSync(dirname(path));
    chownSync(path, owner.uid, owner.gid);
  }
}

function save(file, data) {
  const temp = file + '.' + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
    inheritOwner(temp);
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

function roomCatalog(rows) {
  if (!Array.isArray(rows) || rows.length > 256) throw Error('Invalid Matter room catalog');
  const keys = new Set(), counts = new Map();
  for (const { key, label } of rows) {
    if (!validText(key, 96) || !validText(label, 160) || keys.has(key)) {
      throw Error('Matter rooms require distinct keys and valid UTF-8 keys and labels');
    }
    keys.add(key);
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  const used = new Set(counts.keys());
  return rows.map(({ key, label }) => {
    if (counts.get(label) === 1) return { key, label };
    let n = 1, unique;
    do {
      const suffix = ' (' + key + (n === 1 ? '' : ' ' + n) + ')';
      let prefix = '';
      for (const point of label) {
        if (Buffer.byteLength(prefix + point + suffix) > 160) break;
        prefix += point;
      }
      unique = prefix + suffix;
      n++;
    } while (used.has(unique));
    used.add(unique);
    return { key, label: unique };
  });
}

export class AccessoryMetadata {
  constructor({ directory, namespace, identity, name, rooms = [], roomKey = '' }) {
    if (typeof namespace !== 'string' || !component.test(namespace) || typeof identity !== 'string' || !component.test(identity) || !validText(name, 160)) {
      throw Error('Invalid accessory metadata identity or name');
    }
    this.rooms = roomCatalog(rooms);
    if (roomKey && !this.rooms.some(row => row.key === roomKey)) throw Error('Unknown configured room');
    const privateDir = join(directory, namespace + '-metadata');
    const exchangeRoot = join(directory, namespace + '-homekit');
    this.exchange = join(exchangeRoot, identity);
    mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    mkdirSync(exchangeRoot, { recursive: true, mode: 0o700 });
    if (mkdirSync(this.exchange, { recursive: true, mode: 0o700 })) inheritOwner(this.exchange);
    this.file = join(privateDir, identity + '.json');
    this.data = read(this.file) ?? {
      state: { identity, version: randomUUID(), name, roomKey, writeMask: 1, lastRequest: '', appleStatus: 0, sourceStatus: 0 },
      seed: { name, roomKey }, history: [], binding: null, rooms: [], work: null
    };
    // Only an explicit change to an original config field supersedes a saved edit.
    const state = this.data.state;
    for (const [field, value] of Object.entries({ name, roomKey })) {
      if (this.data.seed[field] !== value) {
        this.data.seed[field] = value;
        state[field] = value;
        state.version = randomUUID();
      }
    }
    if (!this.rooms.some(room => room.key === state.roomKey)) state.roomKey = '';
    this.refreshBinding();
    this.commit();
    this.inventory();
  }

  commit() { save(this.file, this.data); }
  inventory() { save(join(this.exchange, 'inventory.json'), { identity: this.data.state.identity, name: this.data.state.name, rooms: this.rooms }); }

  refreshBinding() {
    const raw = read(join(this.exchange, 'binding.json'));
    let binding = null;
    if (raw?.identity === this.data.state.identity && uuid(raw.home) && uuid(raw.accessory) &&
        raw.rooms && typeof raw.rooms === 'object' && !Array.isArray(raw.rooms)) {
      const rooms = Object.fromEntries(this.rooms.filter(({ key }) => Object.hasOwn(raw.rooms, key) && uuid(raw.rooms[key]))
        .map(({ key }) => [key, raw.rooms[key].toLowerCase()]));
      binding = { home: raw.home.toLowerCase(), accessory: raw.accessory.toLowerCase(), rooms };
    }
    if (JSON.stringify(binding) !== JSON.stringify(this.data.binding) ||
        JSON.stringify(this.rooms) !== JSON.stringify(this.data.rooms)) {
      this.data.binding = binding;
      this.data.rooms = this.rooms;
      this.data.state.version = randomUUID();
      this.commit();
    }
  }

  projection() {
    const { state, binding } = this.data;
    // Include the current source room for discovery even before Apple is bound.
    const rooms = this.rooms.filter(r => r.key === state.roomKey || Object.hasOwn(binding?.rooms ?? {}, r.key));
    const writeMask = Object.keys(binding?.rooms ?? {}).length ? 3 : 1;
    return { state: { ...state, writeMask }, rooms };
  }

  accept(fabric, request) {
    const { identity, expectedVersion, requestKey, name, roomKey } = request;
    if (!fabric || identity !== this.data.state.identity || !uuid(requestKey) || !validText(expectedVersion, 64) ||
        (name === undefined && roomKey === undefined)) throw Error('Invalid metadata request');
    const fingerprint = JSON.stringify([expectedVersion, name, roomKey]);
    const id = requestKey.toLowerCase();
    const prior = this.data.history.find(entry => entry.fabric === fabric && entry.id === id);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw Error('Request key already used for another edit');
      return;
    }
    this.refreshBinding();
    const { state, binding } = this.data;
    if (expectedVersion !== state.version) throw Error('Stale metadata version');
    if (this.data.work) throw Error('Another metadata change is pending');
    if (name !== undefined && (!validText(name, 160) || name === state.name)) throw Error('Invalid or unchanged name');
    if (roomKey !== undefined && (!validText(roomKey, 96) || !Object.hasOwn(binding?.rooms ?? {}, roomKey) ||
        roomKey === state.roomKey)) throw Error('Invalid, unbound or unchanged room');
    const apple = binding && { home: binding.home, accessory: binding.accessory,
      ...(roomKey !== undefined ? { room: binding.rooms[roomKey] } : {}) };
    const before = structuredClone(this.data);
    this.data.work = { id: randomUUID(), identity, name, roomKey, apple, expires: Date.now() + 300000 };
    this.data.history.push({ fabric, id, fingerprint });
    Object.assign(state, { lastRequest: requestKey, version: randomUUID(), appleStatus: apple ? 1 : 4, sourceStatus: 1 });
    try { this.commit(); } catch (error) { this.data = before; throw error; }
  }

  reconcile() {
    this.refreshBinding();
    const { work, state, binding } = this.data;
    if (!work) return;
    if (state.sourceStatus === 1) {
      // The IR and Connector protocols have no metadata write or read operation.
      // The source of truth for these fields is this plugin's persistent profile.
      if (work.name !== undefined) state.name = work.name;
      if (work.roomKey !== undefined) state.roomKey = work.roomKey;
      this.commit();
      const recorded = read(this.file).state;
      const verified = ['name', 'roomKey'].filter(k => work[k] !== undefined).map(k => recorded[k] === work[k]);
      this.inventory();
      state.sourceStatus = verified.every(Boolean) ? 2 : verified.some(Boolean) ? 5 : 4;
    }
    if (state.appleStatus === 1) {
      const receipt = read(join(this.exchange, 'receipt.json'));
      const apple = work.apple;
      if (!sameId(apple.home, binding?.home) || !sameId(apple.accessory, binding?.accessory) ||
          (apple.room && !sameId(apple.room, binding.rooms[work.roomKey]))) {
        state.appleStatus = 4;
      } else if (sameId(receipt?.id, work.id) && receipt.identity === work.identity &&
          sameId(receipt.home, apple.home) && sameId(receipt.accessory, apple.accessory)) {
        const checks = [];
        if (work.name !== undefined) checks.push(receipt.name === work.name);
        if (apple.room) checks.push(sameId(receipt.room, apple.room));
        state.appleStatus = checks.every(Boolean) ? 2 : checks.some(Boolean) ? 5 : 4;
      } else if (Date.now() >= work.expires) {
        state.appleStatus = 4;
      } else {
        save(join(this.exchange, 'request.json'), { id: work.id, identity: work.identity, ...apple, name: work.name, expires: work.expires });
      }
    }
    if (state.appleStatus !== 1) {
      save(join(this.exchange, 'request.json'), {});
      this.data.work = null;
      state.version = randomUUID();
    }
    this.commit();
  }
}

// Called only after authoritative removal. Keep the plugin profile for a later
// return of the same device, but require fresh Apple authorization and binding.
export function retireMetadata(directory, namespace, identity) {
  if (typeof namespace !== 'string' || !component.test(namespace) ||
      typeof identity !== 'string' || !component.test(identity)) throw Error('Invalid metadata path');
  const exchange = join(directory, namespace + '-homekit', identity);
  for (const name of ['request', 'display-request', 'inventory', 'binding', 'receipt', 'display-receipt']) {
    rmSync(join(exchange, name + '.json'), { force: true });
  }
  const file = join(directory, namespace + '-metadata', identity + '.json');
  const data = read(file);
  if (!data) return;
  if (data.state.appleStatus === 1) data.state.appleStatus = 4;
  if (data.state.sourceStatus === 1) data.state.sourceStatus = 4;
  data.binding = null;
  data.work = null;
  data.state.version = randomUUID();
  save(file, data);
}
