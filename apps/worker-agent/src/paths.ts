/**
 * Where the certificate agent keeps things on a worker machine. /var survives image updates
 * (bootc keeps it), so the name and the machine key stay across updates and restarts; a
 * re-install wipes them, and the machine makes the same name again from its network card
 * (CWA-8h) and a new key.
 *
 *   /var/lib/worker-identity/            0700, the agent's own user (systemd StateDirectory)
 *     name                               the machine's name, fixed at first start
 *     machine-key.pem                    the machine key (private, 0600; never leaves the disk)
 *     environment                        dev or prod, from the enrol answer (CWA-24); read by
 *                                        other parts of the image (the remote shell)
 *     agent.json                         how often to renew (from the enrol answer)
 *     identity.json, ca.pem, credentials.json, certificate_config.json, keys/
 *                                        the worker identity (libs/worker-identity/src/client/store.ts)
 *   /run/worker-identity/screen.txt      what the screen console shows at login (CWA-8q)
 *   /run/worker-identity/qr.txt          the QR code of the OpenTofu line (`worker-identity qr`)
 *   /usr/lib/worker-identity/environments/<env>.json
 *                                        each environment's public addresses and authority (CWA-19)
 */
import { join } from 'node:path';

export interface AgentPaths {
  state: string;
  runtime: string;
  environments: string;
  sysClassNet: string;
}

/** The paths on a worker machine; systemd's StateDirectory and RuntimeDirectory set the first two. */
export function agentPaths(env: NodeJS.ProcessEnv = process.env): AgentPaths {
  const or = (name: string, fallback: string) => env[name] || fallback;
  return {
    state: or('STATE_DIRECTORY', '/var/lib/worker-identity'),
    runtime: or('RUNTIME_DIRECTORY', '/run/worker-identity'),
    environments: or(
      'WORKER_ENVIRONMENTS_DIR',
      '/usr/lib/worker-identity/environments',
    ),
    sysClassNet: or('SYS_CLASS_NET', '/sys/class/net'),
  };
}

export const namePath = (p: AgentPaths) => join(p.state, 'name');
export const machineKeyPath = (p: AgentPaths) =>
  join(p.state, 'machine-key.pem');
export const environmentPath = (p: AgentPaths) => join(p.state, 'environment');
export const agentSettingsPath = (p: AgentPaths) => join(p.state, 'agent.json');
export const screenPath = (p: AgentPaths) => join(p.runtime, 'screen.txt');
export const qrPath = (p: AgentPaths) => join(p.runtime, 'qr.txt');
