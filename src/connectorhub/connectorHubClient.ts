/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable max-len */
/* eslint-disable indent */
import {createSocket} from 'dgram';
import {queueForHub} from './hubQueue';
import {PlatformConfig} from 'homebridge';

import {Log} from '../util/log';

import {DeviceCmd, DeviceInfo, DeviceOpCode, GetDeviceListAck, GetDeviceListReq, ReadDeviceAck, ReadDeviceReq, WriteDeviceAck, WriteDeviceReq} from './connector-hub-api';
import {kMulticastIp, kNetworkSettings, kSendPort, ReadDeviceType} from './connector-hub-constants';
import {computeAccessToken, makeGetDeviceListRequest, makeReadDeviceRequest, makeWriteDeviceRequest, tryParse} from './connector-hub-helpers';

// Types we expect for connector hub requests and responses.
type DeviceRequest = GetDeviceListReq|WriteDeviceReq|ReadDeviceReq;
type DeviceResponse = GetDeviceListAck|WriteDeviceAck|ReadDeviceAck;

interface Reply {
  address: string;
  message: DeviceResponse;
}

function exchange(request: DeviceRequest, ip: string, timeout: number): Promise<Reply[]> {
  return new Promise(resolve => {
    const socket = createSocket('udp4');
    const replies = new Map<string, Reply>();
    const multicast = ip === kMulticastIp;
    let finished = false;
    const finish = () => {
      if (finished) {
 return;
}
      finished = true;
      clearTimeout(timer);
      socket.close();
      resolve([...replies.values()]);
    };
    const timer = setTimeout(finish, timeout);
    socket.on('error', err => {
      Log.debug('UDP request failed:', [ip, err.message]);
      finish();
    });
    socket.on('message', (packet, peer) => {
      const msg = tryParse(packet.toString());
      if ((!multicast && peer.address !== ip) || msg?.msgType !== request.msgType + 'Ack') {
 return;
}
      if ('mac' in request && msg.mac !== request.mac) {
 return;
}
      if (request.msgType === 'GetDeviceList' &&
          (!Array.isArray(msg.data) || !msg.mac || !msg.token)) {
 return;
}
      replies.set(peer.address, {address: peer.address, message: msg});
      if (!multicast) {
 finish();
}
    });
    socket.send(JSON.stringify(request), kSendPort, ip);
  });
}

async function sendCommand(request: DeviceRequest, ip: string, control = false) {
  return queueForHub(ip).enqueue(async () => {
    for (let attempt = 0; attempt <= kNetworkSettings.maxRetries; attempt++) {
      const replies = await exchange(request, ip, kNetworkSettings.retryDelayMs * (attempt + 1));
      if (replies.length) {
 return replies[0].message;
}
    }
    return undefined;
  }, control);
}

export class ConnectorHubClient {
  private accessToken: string;

  constructor(
      private readonly config: PlatformConfig,
      private readonly deviceInfo: DeviceInfo,
      private readonly hubIp: string,
      private readonly hubToken: string,
  ) {
    this.accessToken =
        computeAccessToken(this.config.connectorKey, this.hubToken);
  }

  public static getDeviceList(hubIp: string) {
    return queueForHub(hubIp).enqueue(() => exchange(makeGetDeviceListRequest(), hubIp,
        Math.max(1000, kNetworkSettings.retryDelayMs)), false);
  }

  public static readDeviceState(
      deviceInfo: DeviceInfo, hubIp: string, hubToken: string,
      connectorKey: string): Promise<DeviceResponse|undefined> {
    const accessToken = computeAccessToken(connectorKey, hubToken);
    return sendCommand(makeReadDeviceRequest(deviceInfo, accessToken), hubIp);
  }

  public getDeviceState(readType: ReadDeviceType): Promise<DeviceResponse|undefined> {
    if (readType === ReadDeviceType.kActive) {
      const activeReq = makeWriteDeviceRequest(
          this.deviceInfo, this.accessToken,
          {operation: DeviceOpCode.kStatusQuery});
      return sendCommand(activeReq, this.hubIp);
    }
    return sendCommand(
        makeReadDeviceRequest(this.deviceInfo, this.accessToken), this.hubIp);
  }

  public setOpenCloseState(op: DeviceOpCode): Promise<DeviceResponse|undefined> {
    return this.setDeviceState({operation: op});
  }

  public setTargetPosition(position: number): Promise<DeviceResponse|undefined> {
    return this.setDeviceState({targetPosition: position});
  }

  public setTargetAngle(angle: number): Promise<DeviceResponse|undefined> {
    return this.setDeviceState({targetAngle: angle});
  }

  public setDeviceState(command: DeviceCmd): Promise<DeviceResponse|undefined> {
    const request =
        makeWriteDeviceRequest(this.deviceInfo, this.accessToken, command);
    return sendCommand(request, this.hubIp, true);
  }
}
