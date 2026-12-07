/**
 * The machine names itself (CWA-23, CWA-8h): `cw-` and its wired network card's address without
 * colons, e.g. `cw-3c970e1f22a4`. The card's own address is printed on it and is the same after a
 * re-install, so is the name. The name is kept in /var at first start, so a card plugged in later
 * never renames the machine.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { type AgentPaths, namePath } from './paths';
import { readIfThere, writeAtomic } from './files';

export const SELF_NAME = /^cw-[0-9a-f]{12}$/;

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );
const read = (path: string) =>
  readFile(path, 'utf8').then(
    (s) => s.trim(),
    () => '',
  );

/**
 * The wired cards: Ethernet (type 1) with a device behind it (not virtual: no bridge, VPN or
 * container interface), not Wi-Fi, with the address burnt into the card (addr_assign_type 0, not
 * a random or copied one). Sorted by interface name, so the choice is the same at every start.
 */
export async function wiredCards(
  sysClassNet: string,
): Promise<{ name: string; address: string }[]> {
  const cards: { name: string; address: string }[] = [];
  for (const name of (await readdir(sysClassNet)).sort()) {
    const dir = join(sysClassNet, name);
    if ((await read(join(dir, 'type'))) !== '1') continue;
    if (!(await exists(join(dir, 'device')))) continue;
    if (await exists(join(dir, 'wireless'))) continue;
    if (await exists(join(dir, 'phy80211'))) continue;
    if ((await read(join(dir, 'addr_assign_type'))) !== '0') continue;
    const address = (await read(join(dir, 'address'))).toLowerCase();
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(address)) continue;
    if (address === '00:00:00:00:00:00') continue;
    cards.push({ name, address });
  }
  return cards;
}

/**
 * The machine's name: the one kept, or made now from the first wired card and kept. At a first
 * start the card's driver may still be loading, so it looks again each second, `waitMs` in all.
 */
export async function machineName(
  paths: AgentPaths,
  waitMs = 60_000,
): Promise<string> {
  const kept = (await readIfThere(namePath(paths)))?.trim();
  if (kept && SELF_NAME.test(kept)) return kept;
  let [card] = await wiredCards(paths.sysClassNet);
  for (let waited = 0; !card && waited < waitMs; waited += 1000) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    [card] = await wiredCards(paths.sysClassNet);
  }
  if (!card) {
    throw new Error(
      'this machine has no wired network card, so it cannot name itself (CWA-8h)',
    );
  }
  const name = `cw-${card.address.replaceAll(':', '')}`;
  await writeAtomic(namePath(paths), `${name}\n`, 0o644);
  return name;
}
