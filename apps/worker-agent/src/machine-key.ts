/**
 * The machine key (CWA-23, CWA-17, CWA-19): EC P-256, made by the machine at its first start and
 * kept on its own disk, readable by the agent's user only. Nothing secret is on the install
 * media; no TPM. OpenTofu lists its public part, and enrolment proves the machine holds it.
 */
import {
  createPrivateKey,
  generateKeyPairSync,
  type KeyObject,
} from 'node:crypto';
import { type AgentPaths, machineKeyPath } from './paths';
import { readIfThere, writeAtomic } from './files';

export async function machineKey(paths: AgentPaths): Promise<KeyObject> {
  const saved = await readIfThere(machineKeyPath(paths));
  if (saved !== null) {
    const key = createPrivateKey(saved);
    if (key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new Error('the machine key is not EC P-256');
    }
    return key;
  }
  const { privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'prime256v1',
  });
  await writeAtomic(
    machineKeyPath(paths),
    privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    0o600,
  );
  return privateKey;
}
