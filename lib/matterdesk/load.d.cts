import type { MatterAccessory } from 'homebridge';
type Options = {
  directory: string; namespace: string; identity: string; name: string;
  rooms?: {key: string; label: string}[]; roomKey?: string; uniqueId?: unknown;
  label: (name: string) => string; warn?: (error: Error) => void;
  update: (cluster: string, value: Record<string, unknown>) => Promise<unknown>;
};
declare function load(): Promise<{
  attachMetadata: (accessory: MatterAccessory, options: Options) => {
    start: () => Promise<void> | undefined; stop: () => void;
  };
  retireMetadata: (directory: string, namespace: string, identity: string) => void;
  preserveBridgedIdentity: (accessory: MatterAccessory, uniqueId: unknown) => void;
}>;
export = load;
