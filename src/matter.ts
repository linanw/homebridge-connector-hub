import type {MatterAPI, MatterAccessory} from 'homebridge';
import loadMetadata = require('../lib/matterdesk/load.cjs');
import {ConnectorAccessory} from './connectorAccessory';
import {DeviceModel} from './connectorhub/connector-hub-api';
import {ExtendedDeviceInfo, extractHubMac, getDeviceModel, TDBUType} from './connectorhub/connector-hub-helpers';
import {PLATFORM_NAME, PLUGIN_NAME} from './settings';
import {Log} from './util/log';

function label(name: string) {
  let result = '';
  for (const character of name) {
    if (Buffer.byteLength(result + character) > 32) {
      break;
    }
    result += character;
  }
  return result;
}

function coveringType(model: DeviceModel) {
  switch (model) {
    case DeviceModel.kRollerShutter: return 6;
    case DeviceModel.kCurtain:
    case DeviceModel.kCurtainOpenLeft:
    case DeviceModel.kCurtainOpenRight: return 4;
    case DeviceModel.kAwning: return 5;
    default: return 0;
  }
}

export function coveringEndpoint(matter: MatterAPI, handler: ConnectorAccessory): MatterAccessory {
  const {accessory, positionAware} = handler;
  const info = accessory.context.device as ExtendedDeviceInfo;
  const {positions, power, reachable} = handler.matterState();
  const server = matter.deviceRequirements.WindowCovering.WindowCoveringServer;
  const Base = positionAware ? server.with('Lift', 'PositionAwareLift') : server.with('Lift');
  // Handle the device transaction directly. Only hub readback may advance the
  // actual position; an accepted move describes the target.
  class ConnectorCoveringServer extends Base {
    protected handleMovement() {
      // The hub supplies actual position updates after movement.
    }

    async upOrOpen() {
      await super.upOrOpen();
      await handler.setTargetPosition(100);
    }

    async downOrClose() {
      await super.downOrClose();
      await handler.setTargetPosition(0);
    }

    async stopMotion() {
      await super.stopMotion();
      await handler.stopMotion();
    }

    async goToLiftPercentage({liftPercent100thsValue}: {liftPercent100thsValue: number}) {
      if (!positionAware || !Number.isInteger(liftPercent100thsValue) || liftPercent100thsValue < 0 || liftPercent100thsValue > 10000) {
        throw new Error('Unsupported lift percentage');
      }
      await super.goToLiftPercentage({liftPercent100thsValue});
      await handler.setTargetPosition(100 - Math.round(liftPercent100thsValue / 100));
    }
  }
  return {
    UUID: accessory.UUID,
    displayName: label(accessory.displayName),
    serialNumber: info.mac + (info.tdbuType ? (info.tdbuType === TDBUType.kTopDown ? '-T' : '-B') : ''),
    manufacturer: 'Dooya',
    model: label(getDeviceModel(info.deviceType, info.subType, info.tdbuType)),
    deviceType: matter.deviceTypes.WindowCovering.with(ConnectorCoveringServer),
    context: {mac: info.mac},
    clusters: {
      windowCovering: {
        type: coveringType(info.subType),
        configStatus: {operational: true, liftPositionAware: positionAware},
        ...positions,
      },
      bridgedDeviceBasicInformation: {reachable},
      ...(power ? {powerSource: {status: 1, order: 0, description: 'Battery', ...power}} : {}),
    },
  };
}

interface Entry {
  tail: Promise<void>;
  handler?: ConnectorAccessory;
  endpoint?: MatterAccessory;
  metadata?: {stop: () => void};
  previous?: string;
  missing?: boolean;
}

export class ConnectorMatter {
  private readonly entries = new Map<string, Entry>();
  private closed = false;

  constructor(private matter: MatterAPI, private directory: string, private rooms: {key: string; label: string}[] = []) {}

  private entry(id: string) {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {tail: Promise.resolve()};
      this.entries.set(id, entry);
    }
    return entry;
  }

  private queue(entry: Entry, work: () => Promise<void>) {
    entry.tail = entry.tail.then(async () => {
      if (!this.closed) {
        await work();
      }
    }).catch(error => Log.warn('Matter blind update failed:', String(error)));
  }

  restore(accessory: MatterAccessory) {
    const entry = this.entry(accessory.UUID);
    entry.endpoint = accessory;
    this.queue(entry, async () => {
      if (await this.matter.getAccessoryState(accessory.UUID, 'bridgedDeviceBasicInformation')) {
        await this.matter.updateAccessoryState(accessory.UUID, 'bridgedDeviceBasicInformation', {reachable: false});
      }
    });
  }

  changed(handler: ConnectorAccessory) {
    if (this.closed) {
      return;
    }
    const id = handler.accessory.UUID;
    const entry = this.entry(id);
    entry.handler = handler;
    this.queue(entry, async () => {
      if (entry.handler !== handler) {
        return;
      }
      const snapshot = handler.matterState();
      if (!entry.metadata) {
        const endpoint = coveringEndpoint(this.matter, handler);
        const {attachMetadata} = await loadMetadata();
        const metadata = await attachMetadata(endpoint, {
          identity: id, namespace: 'connector', directory: this.directory, rooms: this.rooms,
          name: handler.accessory.displayName, label,
          update: (cluster, attrs) => this.matter.updateAccessoryState(id, cluster, attrs),
          warn: error => Log.warn('MatterDesk metadata update failed:', String(error)),
        });
        try {
          await this.matter.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [endpoint]);
          // Homebridge dispatches native bridge registrations asynchronously.
          // A restored default endpoint lacks the plugin cluster until reattachment.
          const deadline = Date.now() + 5000;
          const ready = async () => {
            const attrs = await this.matter.getAccessoryState(id, 'matterDeskPluginMetadata') as {state?: {identity?: string}}|undefined;
            return attrs?.state?.identity === id;
          };
          while (!await ready()) {
            if (this.closed || Date.now() >= deadline) {
              throw new Error('Timed out waiting for the Matter blind endpoint');
            }
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        } catch (error) {
          metadata.stop();
          throw error;
        }
        entry.endpoint = endpoint;
        entry.metadata = metadata;
        if (this.closed || entry.handler !== handler) {
          metadata.stop();
          return;
        }
        await metadata.start();
      }
      // Homebridge restores cached attributes during registration. Publish
      // the live hub state once after attachment, then only report changes.
      const serialized = JSON.stringify(snapshot);
      if (serialized !== entry.previous) {
        if (handler.positionAware) {
          await this.matter.updateAccessoryState(id, 'windowCovering', snapshot.positions);
        }
        if (snapshot.power) {
          await this.matter.updateAccessoryState(id, 'powerSource', snapshot.power);
        }
        await this.matter.updateAccessoryState(id, 'bridgedDeviceBasicInformation', {reachable: snapshot.reachable});
        entry.previous = serialized;
      }
    });
  }

  reconcileCache(hub: string, devices: string[]) {
    for (const [id, entry] of this.entries) {
      const mac = entry.endpoint?.context.mac;
      if (entry.handler || typeof mac !== 'string' || extractHubMac(mac) !== hub) {
        continue;
      }
      if (devices.includes(mac)) {
        entry.missing = false;
      } else if (entry.missing) {
        this.remove(id);
      } else {
        entry.missing = true;
      }
    }
  }

  remove(id: string) {
    const entry = this.entries.get(id);
    if (!entry) {
      return;
    }
    entry.handler = undefined;
    this.queue(entry, async () => {
      entry.metadata?.stop();
      entry.metadata = undefined;
      if (entry.endpoint) {
        await this.matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [entry.endpoint]);
        entry.endpoint = undefined;
      }
      const {retireMetadata} = await loadMetadata();
      retireMetadata(this.directory, 'connector', id);
      entry.previous = undefined;
      if (!entry.handler) {
        this.entries.delete(id);
      }
    });
  }

  close() {
    this.closed = true;
    for (const entry of this.entries.values()) {
      entry.metadata?.stop();
    }
  }
}
