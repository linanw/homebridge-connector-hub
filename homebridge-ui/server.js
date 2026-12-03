const { HomebridgePluginUiServer } = require('@homebridge/plugin-ui-utils');
const { loadInventory } = require('./storage');
const { project, alias, packages } = require('./devices');

const server = new HomebridgePluginUiServer();
server.onRequest('/device-identifiers', () => loadInventory(server, { alias, packages, project }));
server.ready();
