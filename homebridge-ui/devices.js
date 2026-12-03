const { ip, mac } = require('./storage');
const alias = 'ConnectorHub';
const packages = ['@linanw/homebridge-connector-hub', 'homebridge-connector-hub'];
const wifiMotors = new Set(['22000000', '22000002', '22000005']);

function project(configs, cache) {
  const rows = [];
  const addresses = new Set();
  for (const accessory of cache) {
    const info = accessory.context?.device;
    if (typeof info?.mac !== 'string' || !info.mac) continue;
    const address = ip(info.hubIp);
    if (address) addresses.add(address);
    // RF motor IDs consist of the six-byte hub MAC and a two-byte motor number.
    // The complete protocol ID is not a MAC address belonging to the motor.
    const direct = wifiMotors.has(info.deviceType);
    const physicalMac = direct ? mac(info.mac) : mac(info.hubMac) || (/^[0-9a-f]{16}$/i.test(info.mac) ? mac(info.mac.slice(0, 12)) : '');
    rows.push([accessory.displayName, info.mac, direct ? 'Device' : 'Hub', address, physicalMac]);
  }
  for (const config of configs) {
    for (const value of config.hubIps || []) {
      const address = ip(value);
      if (!address || addresses.has(address)) continue;
      rows.push(['Configured Connector host', '', '', address, '']);
      addresses.add(address);
    }
  }
  return rows;
}
module.exports = { alias, packages, project };
