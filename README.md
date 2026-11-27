# Homebridge Blinds Connector with Matter

Install the public beta in the Homebridge plugin directory with `npm install @linanw/homebridge-connector-hub@beta`. Homebridge 2.4.0 provides the native Matter API used by this release. Enable Matter on the bridge or child bridge hosting the `ConnectorHub` platform and pair its Matter code with your controller. On a HAP-only bridge the plugin exposes its existing HomeKit window coverings and batteries.

### Window coverings

A discovered motor exposes open, close and stop. A motor reporting position feedback also exposes a lift percentage. The endpoint uses Matter's 0% open and 100% closed convention and honors the existing direction settings, Wi-Fi curtain handling and independent top-down/bottom-up controls. A position update comes from a hub report. One-way motors provide open, close and stop. A motor with battery telemetry can also publish battery level. The Connector hub reports many position changes only after the movement finishes.

### Upgrading an existing installation

1. Stop Homebridge and back up its configuration, including the child bridge username, the accessory caches, the `persist` directory and Matter storage. Record your existing package version.
2. Replace the unscoped plugin with `@linanw/homebridge-connector-hub@beta` in the same Homebridge installation. Keep your `ConnectorHub` platform configuration and `connectorKey`. If the Homebridge installation has a package allowlist or an explicitly qualified platform name, update its plugin identifier to the scoped name.
3. Restart with the scoped fork as the sole registration of `ConnectorHub`. Homebridge migrates cached accessory ownership using the active platform alias. The UUID still derives from the motor MAC and, for a dual-motor blind, the motor designation. Confirm the existing HomeKit accessories, then enable Matter on that bridge if desired.

To roll back, stop Homebridge, reinstall the recorded unscoped version, and restore the matching configuration, caches and storage backup before starting it.

### MatterDesk names and rooms

MatterDesk's accessory editor saves a name or room in this plugin's persistent metadata under `<Homebridge storage>/connector-metadata`. The Connector LAN motor protocol has no name or room write command. A verified source result refers to the plugin's local record. Apple Home has its own verification status.

For Apple Home updates, mount `<Homebridge storage>/connector-homekit` in the MatterDesk NAS worker as `/srv/homekit-exchanges/connector`, with read/write access for the worker. When Homebridge runs as root, create the dedicated exchange directory before first start, set its owner to the worker UID and its mode to 0700. If devices have already registered, apply that ownership to the exchange subtree. The plugin preserves this owner on new device directories and files. Keep the separate metadata journal private. In the shared MatterDesk Home iOS companion, select the Connector controller and confirm the Apple home, accessory and room mappings. Keep the companion open while applying changes. For a dual-motor blind, bind each control to its corresponding Apple accessory. [MatterDesk Home setup](https://github.com/linanw/MatterDesk/blob/main/apps/ios/README.md)

The optional `matterRooms` platform field provides room choices. For example, `[{"key":"office","label":"Office"}]` adds Office to the companion's binding screen. Use stable unique keys and distinct display labels for rooms with the same name. MatterDesk offers a room for editing after the corresponding Apple room is bound. Initial room membership is unknown until explicitly assigned.

### Release 1.2.0-beta.1

Based on [gormanb/homebridge-connector-hub v1.1.9](https://github.com/gormanb/homebridge-connector-hub/tree/v1.1.9) at `a68f2b9`, with the linanw fork's serialized per-hub queue, retry/backoff, stale-state handling and two-list removal checks from `13577a2`. The fork adds native Matter endpoints, the MatterDesk metadata cluster, and a public scoped npm package.

The Linux test suite exercises Homebridge 2.4.0 and real matter.js Window Covering commands against simulated hardware, including one-way motors, TDBU, Wi-Fi curtain direction, ACK failures and battery reports. An actual Homebridge upgrade and restart with a loopback UDP hub verifies cached HAP ownership and UUID, Matter endpoint number, metadata identity, and a changed position after restart. Metadata tests exercise persisted edits, binding and receipts. Physical motors, wireless commissioning and an authorized iPhone have not been exercised for this beta.

## Upstream documentation

This plugin exposes blinds, shades, curtains and similar devices managed by a Connector Motor Hub [DD7002B](https://fccid.io/VYYDD7002B/User-Manual/User-manual-4082340)/[DD1554](https://fccid.io/VYY1554A00/Users-Manual/User-Manual-4750744) or compatible bridge - as well as standalone Wifi motors such as the [DT72TE, DT72TV, DM35F and DM45E](https://dooya.in/wi-fi-motors/) series - as Homekit accessories. These are typically manufactured by [Dooya](https://dooya.in/wi-fi-system/) and sold under various brand names. If your devices are controlled by the Connector+ app ([iOS](https://apps.apple.com/us/app/connector/id1344058317)/[Android](https://play.google.com/store/apps/details?id=com.smarthome.app.connector&gl=US)) or one of the branded apps from the manufacturers listed below, this plugin will make them available in Homekit.

In addition to the Dooya devices mentioned above, the plugin is also expected to work with devices sold by the following vendors, which use the same network protocol:

- [AMP Motorization](https://www.ampmotorization.com/)
- [Alta Bliss Automation](https://www.altawindowfashions.com/product/automation/bliss-automation/)
- [Bloc Blinds](https://www.blocblinds.com/)
- [Brel Home](https://www.brel-home.nl/)
- [3 Day Blinds](https://www.3dayblinds.com/)
- [Diaz](https://www.diaz.be/en/)
- [Coulisse B.V.](https://coulisse.com/) [Motion Blinds](https://motionblinds.com/)
- [Gaviota](https://www.gaviotagroup.com/en/)
- [Havana Shade](https://havanashade.com/)
- [Hurrican Shutters Wholesale](https://www.hurricaneshutterswholesale.com/)
- [Inspired Shades](https://www.inspired-shades.com/)
- [iSmartWindow](https://www.ismartwindow.co.nz/)
- [Martec](https://www.martec.co.nz/)
- [Raven Rock MFG](https://www.ravenrockmfg.com/)
- [ScreenAway](https://www.screenaway.com.au/)
- [Smart Blinds](https://www.smartblinds.nl/)
- [Smart Home](https://www.smart-home.hu/)
- [Uprise Smart Shades](http://uprisesmartshades.com/)

The following hubs/bridges are also expected to work with this plugin:

- CM-20 Motion Blinds bridge
- CMD-01 Motion Blinds mini-bridge
- DD7002B Connector bridge
- D1554 Connector mini-bridge
- DD7002B Brel-Home box
- D1554 Brel Home USB plug

Note that the blinds/curtains/etc must already have been paired with the app in order for them to be visible to this plugin.

## Instructions

In the plugin configuration, fill in the `App Key` field. The key can be obtained using the Connector+ app:
- In the top-left corner of the screen, tap the Menu button (☰)
- Tap your account profile picture, then go to the About page
- Tap the screen five times to display the key.

For branded apps, the key can be obtained using similar approaches:

- In the Coulisse Motion Blinds app, go to Settings > About and tap the screen five times.
- In the Brel Home app, go to the Me page and tap five times on either the `version` field (iOS) or to the right of the photo placeholder (Android).
- In the Bloc Blinds app, go to Settings > About and tap five times on the Bloc Blinds icon.

This is the only mandatory configuration required by the plugin. The plugin will attempt to automatically find your devices via UDP multicast. If this does not work, you can use the `Connector Hub / Wifi Device IPs` section to manually point the plugin to your hub and/or standalone devices.

## Acknowledgements

Thanks to [@alexbacchin](https://github.com/alexbacchin) for putting together [a repo full of documentation](https://github.com/alexbacchin/ConnectorBridge) about the Connector hub network protocol. I had almost given up on finding a way to make my blinds visible to Homekit until I stumbled across it :smiley:
