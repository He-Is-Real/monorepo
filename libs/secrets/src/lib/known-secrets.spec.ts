import { keepReadSecrets, removeSecrets } from './known-secrets';
import { readSecret } from './read-secret';
import { Work } from './work';

const VALUE = 'made up for this test';
const read = () =>
  readSecret('a-secret', {
    project: 'test',
    client: {
      accessSecretVersion: async () => [{ payload: { data: VALUE } }],
    },
  });
const cleaned = () => removeSecrets(`It is ${VALUE}.`, [], new Work(10_000));

it('a service keeps the secrets it reads only once it asks to (REQ-ERR-052)', async () => {
  await read();
  expect(cleaned()).toBe(`It is ${VALUE}.`);
  keepReadSecrets();
  expect(cleaned()).toBe(`It is ${VALUE}.`);
  await read();
  expect(cleaned()).toBe('It is [removed].');
});
