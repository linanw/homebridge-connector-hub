/* eslint-disable indent */
import {ConnectorHubPlatform} from '../platform';
import {Log} from '../util/log';
import {DeviceModel, GetDeviceListAck, ReadDeviceAck} from './connector-hub-api';
import {isInvalidAck, isWifiBridge, TDBUType} from './connector-hub-helpers';
import {ConnectorHubClient} from './connectorHubClient';

export async function doDiscovery(hubIp: string, platform: ConnectorHubPlatform, failures = 0) {
  let complete = false;
  try {
    const replies = await ConnectorHubClient.getDeviceList(hubIp);
    complete = replies.length > 0;
    for (const {address, message} of replies) {
      const list = message as GetDeviceListAck;
      const motors = list.data.filter(device => !isWifiBridge(device.deviceType));
      platform.reconcileHub(list.mac, address, list.token, motors.map(device => device.mac));
      for (const device of motors) {
        const state = await ConnectorHubClient.readDeviceState(
            device, address, list.token, platform.config.connectorKey) as ReadDeviceAck|undefined;
        if (state && !isInvalidAck(state)) {
          await platform.registerDevice(address, state, list.token, list.mac);
        } else {
          complete = false;
        }
      }
    }
  } catch (err) {
    Log.error('Hub discovery error:', [hubIp, String(err)]);
  }
  if (!complete && !failures) {
    Log.warn('Hub discovery incomplete, retrying:', hubIp);
  } else if (complete && failures) {
    Log.info('Hub discovery recovered:', hubIp);
  }
  const delay = complete ? 300000 : Math.min(60000, 5000 * 2 ** Math.min(failures, 4));
  setTimeout(() => doDiscovery(hubIp, platform, complete ? 0 : failures + 1), delay);
}

// Function which returns an array of information about a possibly-TDBU device.
export function identifyTdbuDevices(deviceState: ReadDeviceAck): TDBUType[] {
  return (deviceState.data.type === DeviceModel.kTopDownBottomUp) ?
      [TDBUType.kTopDown, TDBUType.kBottomUp] :
      [TDBUType.kNone];
}